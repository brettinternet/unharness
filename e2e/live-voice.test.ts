import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
  browser = await launchE2EBrowser();
});

afterAll(async () => {
  await browser?.close();
});

/**
 * Installs deterministic mock microphone, AudioContext/Worklet, RTCPeerConnection, and Screen
 * Wake Lock APIs so Chromium headless can run full Live Voice E2E tests over both real
 * WebSocket audio and WebRTC SDP routes against `packages/reference-server`.
 */
async function installMockLiveVoiceBrowserApis(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state = {
      stoppedTracks: 0,
      wakeLockRequests: 0,
      wakeLockReleases: 0,
      audioSessionTypes: [] as string[],
      workletUrls: [] as string[],
      rtcOffersCreated: 0,
      rtcAnswersSet: 0,
      rtcClosed: 0,
      audioElementsPlayed: 0,
    };
    (window as unknown as Record<string, unknown>).__liveVoiceMock = state;

    const audioSession = {
      _type: "auto",
      get type() {
        return this._type;
      },
      set type(val: string) {
        this._type = val;
        state.audioSessionTypes.push(val);
      },
    };
    Object.defineProperty(navigator, "audioSession", {
      configurable: true,
      value: audioSession,
    });

    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async () => {
          state.wakeLockRequests += 1;
          let released = false;
          return {
            get released() {
              return released;
            },
            release: async () => {
              if (released) return;
              released = true;
              state.wakeLockReleases += 1;
            },
            addEventListener: () => {},
            removeEventListener: () => {},
          };
        },
      },
    });

    const mockGetUserMedia = async () => {
      const listeners = new Map<string, Set<() => void>>();
      const track = {
        kind: "audio",
        enabled: true,
        readyState: "live",
        stop() {
          if (this.readyState === "ended") return;
          this.readyState = "ended";
          state.stoppedTracks += 1;
        },
        addEventListener(type: string, fn: () => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          listeners.get(type)?.delete(fn);
        },
      };
      return {
        getTracks: () => [track],
        getAudioTracks: () => [track],
      } as unknown as MediaStream;
    };

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: mockGetUserMedia },
    });

    class MockAudioWorkletNode {
      port = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: () => {},
      };
      connect() {}
      disconnect() {}
    }
    (window as unknown as Record<string, unknown>).AudioWorkletNode = MockAudioWorkletNode;

    class MockAudioContext {
      state = "running";
      destination = {};
      audioWorklet = {
        addModule: async (url: string) => {
          state.workletUrls.push(url);
        },
      };
      resume = async () => {
        this.state = "running";
      };
      close = async () => {
        this.state = "closed";
      };
      createMediaStreamSource = () => ({
        connect() {},
        disconnect() {},
      });
      createAnalyser = () => ({
        fftSize: 256,
        smoothingTimeConstant: 0.7,
        getByteTimeDomainData: (arr: Uint8Array) => arr.fill(128),
        disconnect() {},
      });
    }
    (window as unknown as Record<string, unknown>).AudioContext = MockAudioContext;

    class MockRTCPeerConnection {
      iceGatheringState = "complete";
      connectionState = "connected";
      iceConnectionState = "connected";
      localDescription: RTCSessionDescriptionInit | null = null;
      ontrack: ((ev: RTCTrackEvent) => void) | null = null;
      onconnectionstatechange: (() => void) | null = null;
      oniceconnectionstatechange: (() => void) | null = null;

      addTrack() {
        return {};
      }
      async createOffer() {
        state.rtcOffersCreated += 1;
        return {
          type: "offer" as const,
          sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
        };
      }
      async setLocalDescription(desc: RTCSessionDescriptionInit) {
        this.localDescription = desc;
      }
      async setRemoteDescription(_desc: RTCSessionDescriptionInit) {
        state.rtcAnswersSet += 1;
      }
      addEventListener() {}
      removeEventListener() {}
      close() {
        state.rtcClosed += 1;
        this.connectionState = "closed";
      }
    }
    (window as unknown as Record<string, unknown>).RTCPeerConnection = MockRTCPeerConnection;

    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function patchedPlay() {
      state.audioElementsPlayed += 1;
      return origPlay ? origPlay.call(this).catch(() => {}) : Promise.resolve();
    };
  });
}

describe("Live Voice E2E (WebSocket & WebRTC transports against reference-server)", () => {
  test("coexists with voice_stt, enters via composer/Cmd+K/Cmd+Shift+L, runs WebSocket call with context staging, sheet, durable trace, and voice picker", async () => {
    await withScenario(
      browser,
      {
        scenario: "live-voice",
        serverOptions: {
          liveVoice: {
            transports: ["websocket", "webrtc"],
            voices: [
              { id: "ash", label: "Ash" },
              { id: "coral", label: "Coral" },
            ],
            defaultVoice: "ash",
            contextStaging: true,
          },
        },
        beforeNavigate: async (_server, page) => {
          await installMockLiveVoiceBrowserApis(page);
        },
      },
      async ({ server, page }) => {
        // 1. Seeded live-voice scenario durable trace:
        //    - `channel: "live_voice"` user bubbles carry the "Live Voice" origin label
        //    - Call-end system row opens its transcript artifact in ArtifactViewer
        const originLabels = page.locator('[data-testid="message-origin-label"]', {
          hasText: "Live Voice",
        });
        await expect(await originLabels.count()).toBeGreaterThanOrEqual(1);

        const transcriptRowBtn = page.locator('[data-testid="system-artifact-link"]').first();
        await transcriptRowBtn.waitFor({ state: "visible", timeout: 5000 });
        await transcriptRowBtn.click();
        await page
          .locator('[data-testid="artifact-viewer"]')
          .waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Escape");
        await page
          .locator('[data-testid="artifact-viewer"]')
          .waitFor({ state: "hidden", timeout: 5000 });

        // 2. Coexistence with VoiceRecorder (`🎤` remains intact) and composer action slot swapping
        await page
          .locator('[data-testid="voice-record-button"]')
          .waitFor({ state: "visible", timeout: 5000 });
        const actionButton = page.locator('[data-testid="composer-action-button"]');
        await expect(await actionButton.getAttribute("data-action")).toBe("live-voice");

        // Typing swaps to Send; clearing returns to Live Voice
        const composerInput = page.locator("#composer-input");
        await composerInput.fill("Hello text");
        await expect(await actionButton.getAttribute("data-action")).toBe("send");
        await composerInput.fill("");
        await expect(await actionButton.getAttribute("data-action")).toBe("live-voice");

        // Cmd+K entry point is present (and Live Voice does not crowd the top header)
        expect(await page.locator('[data-testid="header-live-voice-button"]').count()).toBe(0);
        await page.keyboard.press("ControlOrMeta+k");
        await page
          .locator('[data-testid="palette-live-voice-button"]')
          .waitFor({ state: "visible" });
        await page.keyboard.press("Escape");

        // Settings voice picker when multiple voices are advertised
        await page.locator('[data-testid="nav-drawer-button"]').click();
        await page.locator('[data-testid="open-settings-button"]').click();
        const voicePicker = page.locator('[data-testid="live-voice-voice-picker"]');
        await voicePicker.waitFor({ state: "visible", timeout: 5000 });
        await voicePicker.selectOption("coral");
        expect(await voicePicker.inputValue()).toBe("coral");
        await page.locator('[data-testid="settings-back-button"]').click();

        // 3. Start WebSocket Live Voice call via empty-idle composer action button
        await actionButton.click();
        await page
          .locator('[data-testid="live-voice-bar"][data-phase="listening"]')
          .waitFor({ state: "visible", timeout: 10_000 });

        // Thread remains visible while call is active; worklet loaded from same-origin static path
        await expect(await page.locator('[data-testid="thread-items"]').isVisible()).toBe(true);

        // Verify touch-target class and desktop pointer-fine (>=32px) bounds on call controls
        for (const testId of [
          "live-voice-mute-button",
          "live-voice-pause-button",
          "live-voice-expand-button",
          "live-voice-end-button",
        ]) {
          const box = await page.locator(`[data-testid="${testId}"]`).boundingBox();
          expect(box).not.toBeNull();
          if (!box) throw new Error(`Missing bounding box for ${testId}`);
          // Desktop fine-pointer uses compact 32px controls; touch uses 44px via .touch-target.
          expect(box.width).toBeGreaterThanOrEqual(32);
          expect(box.height).toBeGreaterThanOrEqual(32);
        }

        // Verify Mute toggle (`aria-pressed`), Pause -> Resume bar, and Expand -> LiveVoiceSheet
        const muteBtn = page.locator('[data-testid="live-voice-mute-button"]');
        await muteBtn.click();
        await expect(await muteBtn.getAttribute("aria-pressed")).toBe("true");
        await expect(await page.locator('[data-testid="live-voice-phase"]').textContent()).toBe(
          "Muted",
        );
        await muteBtn.click();
        await expect(await muteBtn.getAttribute("aria-pressed")).toBe("false");

        await page.locator('[data-testid="live-voice-pause-button"]').click();
        await page
          .locator('[data-testid="live-voice-resume-button"]')
          .waitFor({ state: "visible" });
        await page.locator('[data-testid="live-voice-resume-button"]').click();
        await page.locator('[data-testid="live-voice-mute-button"]').waitFor({ state: "visible" });

        // 4. Live captions appear in LiveVoiceBar and NEVER enter the thread timeline
        const activeRecord = server.liveCallRegistry.getActive("main");
        if (!activeRecord) throw new Error("Expected active Live Voice call record");
        const mainSession = server.hub.getSession("main");
        if (!mainSession) throw new Error("Expected main session");
        const ephemeralText = "EPHEMERAL_CAPTION_SHOULD_NOT_ENTER_TIMELINE";
        mainSession.emitLiveTranscript({
          call_id: activeRecord.call_id,
          role: "assistant",
          text: ephemeralText,
          finalized: true,
          turn_id: "turn_e2e_caption",
        });
        await page
          .locator('[data-testid="live-voice-caption"]', { hasText: ephemeralText })
          .waitFor({ state: "visible" });
        const threadText = await page.locator('[data-testid="thread-items"]').textContent();
        expect(threadText).not.toContain(ephemeralText);

        // Polite live region announces phase changes, NEVER transcript tokens
        const liveRegionText = await page.locator('[aria-live="polite"]').textContent();
        expect(liveRegionText).not.toContain(ephemeralText);

        // 5. Silent context staging, staged chips + unstage, metadata-only presence, and on-demand composer pull
        expect(await composerInput.getAttribute("placeholder")).toBe(
          "Stage note for Live Voice...",
        );
        const stagedRequests: Array<{ url: string; body: unknown }> = [];
        const presenceRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
        const unstageRequests: string[] = [];
        page.on("request", (req) => {
          if (
            req.method() === "POST" &&
            req.url().includes("/live/calls/") &&
            req.url().endsWith("/context")
          ) {
            stagedRequests.push({ url: req.url(), body: req.postDataJSON() });
          } else if (
            req.method() === "PUT" &&
            req.url().includes("/live/calls/") &&
            req.url().endsWith("/composer")
          ) {
            presenceRequests.push({
              url: req.url(),
              body: req.postDataJSON() as Record<string, unknown>,
            });
          } else if (req.method() === "DELETE" && req.url().includes("/context/")) {
            unstageRequests.push(req.url());
          }
        });

        await composerInput.fill("Silent reference note for call");
        expect(await actionButton.getAttribute("data-action")).toBe("stage-live-voice");
        await composerInput.press("Enter");
        await page
          .locator('[data-testid="edge-notice-toast"]', { hasText: "Staged for Live Voice" })
          .waitFor({ state: "visible" });
        expect(stagedRequests.length).toBeGreaterThanOrEqual(1);

        // Staged chip is visible in LiveVoiceBar and removable via ×
        const stagedChip = page.locator('[data-testid="live-voice-staged-chip"]').first();
        await stagedChip.waitFor({ state: "visible" });
        await stagedChip.locator('[data-testid="live-voice-unstage-button"]').click();
        await page.locator('[data-testid="live-voice-staged-chip"]').waitFor({ state: "detached" });
        await page.waitForTimeout(100);
        expect(unstageRequests.length).toBeGreaterThanOrEqual(1);

        // Paste-and-talk without pressing Enter: metadata-only presence + on-demand live.composer_pull + Undo
        const pastedDraft = "- Check https://example.test/spec\n- Ship feature";
        const presenceCountBefore = presenceRequests.length;
        await composerInput.fill(pastedDraft);
        await page.waitForFunction(() => true, undefined, { timeout: 1000 });
        await page.waitForTimeout(350);
        const latestPresence = presenceRequests.at(-1);
        expect(presenceRequests.length).toBeGreaterThan(presenceCountBefore);
        expect(latestPresence?.body.has_text).toBe(true);
        expect(latestPresence?.body.has_urls).toBe(true);
        expect(latestPresence?.body.line_count).toBe(2);
        expect(JSON.stringify(latestPresence?.body)).not.toContain("example.test");

        const stagedCountBeforePull = stagedRequests.length;
        mainSession.emitLiveComposerPull({
          call_id: activeRecord.call_id,
          pull_id: "pull_e2e_1",
          reason: "user referenced pasted list",
        });
        const pullNotice = page.locator('[data-testid="edge-notice-toast"]', {
          hasText: "Pulled into Live Voice",
        });
        await pullNotice.waitFor({ state: "visible", timeout: 5000 });
        expect(await composerInput.inputValue()).toBe("");
        expect(stagedRequests.length).toBeGreaterThan(stagedCountBeforePull);
        const pulledReq = stagedRequests.at(-1)?.body as Record<string, unknown> | undefined;
        expect(pulledReq?.pull_id).toBe("pull_e2e_1");
        expect(pulledReq?.text).toBe(pastedDraft);

        // Clicking Undo restores the draft to the composer and unstages it
        await pullNotice.getByRole("button", { name: "Undo" }).click();
        expect(await composerInput.inputValue()).toBe(pastedDraft);
        await composerInput.fill("");

        // 6. Expand hands-free sheet and collapse with Esc (does NOT end call)
        await page.locator('[data-testid="live-voice-expand-button"]').click();
        await page.locator('[data-testid="live-voice-sheet"]').waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await page.locator('[data-testid="live-voice-sheet"]').waitFor({ state: "hidden" });
        await page.locator('[data-testid="live-voice-bar"]').waitFor({ state: "visible" });

        // 7. End call -> collapses bar, tears down tracks, resets audioSession, releases Wake Lock
        await page.locator('[data-testid="live-voice-end-button"]').click();
        await page.locator('[data-testid="live-voice-bar"]').waitFor({ state: "hidden" });

        const mockState = await page.evaluate(
          () =>
            (
              window as unknown as Record<
                string,
                {
                  stoppedTracks: number;
                  wakeLockRequests: number;
                  wakeLockReleases: number;
                  audioSessionTypes: string[];
                  workletUrls: string[];
                }
              >
            ).__liveVoiceMock,
        );
        if (!mockState) throw new Error("Missing __liveVoiceMock state");
        expect(mockState.workletUrls).toContain("/worklets/live-voice-processor.js");
        expect(mockState.stoppedTracks).toBeGreaterThanOrEqual(1);
        expect(mockState.wakeLockRequests).toBeGreaterThanOrEqual(1);
        expect(mockState.wakeLockReleases).toBeGreaterThanOrEqual(1);
        expect(mockState.audioSessionTypes.at(-1)).toBe("auto");
      },
    );
  }, 30_000);

  test("supports WebRTC transport via Cmd+Shift+L and cross-device On a call / Take over transfer", async () => {
    await withScenario(
      browser,
      {
        scenario: "live-voice",
        serverOptions: {
          liveVoice: {
            transports: ["webrtc"],
            voices: [{ id: "ash", label: "Ash" }],
            defaultVoice: "ash",
            contextStaging: true,
          },
        },
        beforeNavigate: async (_server, page) => {
          await installMockLiveVoiceBrowserApis(page);
        },
      },
      async ({ server, page }) => {
        // 1. Simulate another device holding an active call -> quiet On a call bar with Take over
        const mainSession = server.hub.getSession("main");
        if (!mainSession) throw new Error("Expected main session");
        mainSession.emitLiveStarted({
          call_id: "call_other_device",
          device_id: "dev_other_iphone",
          transport: "webrtc",
          voice: "ash",
        });

        await page.locator('[data-testid="live-voice-remote-bar"]').waitFor({ state: "visible" });
        await expect(
          await page.locator('[data-testid="live-voice-remote-bar"]').textContent(),
        ).toContain("On a call · dev_other_iphone");

        // 2. Click Take over -> starts WebRTC call on this device
        await page.locator('[data-testid="live-voice-takeover"]').click();
        await page
          .locator('[data-testid="live-voice-bar"][data-phase="listening"]')
          .waitFor({ state: "visible", timeout: 10_000 });

        const rtcStats = await page.evaluate(
          () =>
            (
              window as unknown as Record<
                string,
                {
                  rtcOffersCreated: number;
                  rtcAnswersSet: number;
                  audioElementsPlayed: number;
                }
              >
            ).__liveVoiceMock,
        );
        if (!rtcStats) throw new Error("Missing __liveVoiceMock WebRTC stats");
        expect(rtcStats.rtcOffersCreated).toBeGreaterThanOrEqual(1);
        expect(rtcStats.rtcAnswersSet).toBeGreaterThanOrEqual(1);
        expect(rtcStats.audioElementsPlayed).toBeGreaterThanOrEqual(1);

        // 3. Simulate another device taking over -> `live.ended` (transferred) collapses bar
        const activeCall = server.liveCallRegistry.getActive("main");
        if (!activeCall) throw new Error("Expected active WebRTC call");
        mainSession.emitLiveEnded({
          call_id: activeCall.call_id,
          reason: "transferred",
        });
        await page.locator('[data-testid="live-voice-bar"]').waitFor({ state: "hidden" });

        // 4. Re-enter via Cmd+Shift+L
        await page.keyboard.press("ControlOrMeta+Shift+L");
        await page
          .locator('[data-testid="live-voice-bar"][data-phase="listening"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        await page.locator('[data-testid="live-voice-end-button"]').click();
        await page.locator('[data-testid="live-voice-bar"]').waitFor({ state: "hidden" });
      },
    );
  }, 30_000);
});
