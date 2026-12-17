---
id: UNH-68
title: Add optional hands-free spoken replies with technical-prose normalization
status: draft
priority: low
labels: [pwa, ux]
related: [UNH-73, UNH-75, UNH-76]
rank: x
created: 2026-12-16T22:34:44Z
updated: 2026-12-17T20:04:53Z
---

Extend Unharness's review-first voice recording with an optional hands-free spoken-reply mode for personal assistants:
- Technical-prose speech normalizer: parse Markdown via a lexer (never brittle backtracking regexes) to speak technical text naturally—e.g. file paths as filename + extension, line ranges as 'lines 42 to 60', CLI flags and snake/camelCase identifiers as words, bare URLs as their host, and fenced code blocks summarized as 'a code block'—while preserving exact text for screen readers.
- Idle-halting waveform & wake lock: provide a calm accent waveform driven by live voice/audio level on a single requestAnimationFrame loop that eases to a still frame and stops completely while idle (and stays static under prefers-reduced-motion), paired with Screen Wake Lock during active listening/speaking and an explicit Play fallback when mobile autoplay is blocked.
- Privacy boundary: TTS audio comes only from the user's configured backend or on-device speech synthesis; never send private transcripts to third-party cloud TTS services.

## Acceptance criteria

- [ ] Markdown-to-speech normalizer cleanly converts code blocks, file paths, line ranges, URLs, flags, and identifiers into natural spoken text with unit tests covering technical edge cases
- [ ] Optional spoken-reply mode supports stop/Esc interruption, mobile autoplay fallback button, Screen Wake Lock while active, and an idle-halting reduced-motion-safe waveform
- [ ] Spoken replies remain strictly opt-in in Settings and never transmit private text to third-party cloud services

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Revisit after the Live Voice gate (UNH-76). Live Voice covers hands-free conversation; what stays unique here is private, offline read-aloud of a settled message with the technical-prose normalizer.
