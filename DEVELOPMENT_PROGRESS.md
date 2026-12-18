# Advanced Editor Development Progress

## Current status

- Branch requested: `feature/advanced-score-editor`
- Current status: **Phase 11A and 11B implemented; Phase 12 core remains pending browser/export integration coverage**
- Transcription engine: untouched
- Remote repository: no push performed

## Completed work

### Phase 0 — Architecture investigation

- Read `ADVANCED_EDITOR_PLAN.md` and examined the frontend editor/store,
  project screen and hooks, playback, export, score rendering, backend project
  persistence, MIDI track handling and MusicXML generation.
- Created `ARCHITECTURE_REVIEW.md` with architecture/data flow, current models,
  already implemented requirements, gaps, file locations, compatibility notes,
  test baseline/commands and the detailed phase plan.
- Baseline frontend: `Push-Location studio\web; npm test; Pop-Location` —
  19 files passed, 242 tests passed.
- Baseline backend: `.\.venv\Scripts\python.exe -m pytest -q studio\tests` —
  307 passed.
- Frontend dependencies were initially missing. Ran `npm ci` from
  `studio\web` using the existing lockfile; no dependency manifests changed.
  npm reported one high-severity audit finding and noted the optional `gl`
  native install script was not approved. Neither affected baseline tests.

## Decisions and constraints

- Run every shell command from the repository root,
  `E:\Users\lillemt\source\repos\MuScriptor`; do not rely on a working-directory
  change persisting between tool calls.
- Use `npm --prefix studio/web test` for frontend tests,
  `npm --prefix studio/web run build` for the frontend build, and
  `.\.venv\Scripts\python.exe -m pytest studio/tests -q` for backend tests.
- Frontend dependencies are already installed. Do not install pnpm; only use
  `npm --prefix studio/web ci` if dependency restoration becomes necessary.
- `studio/web` is the frontend target. Do not modify the separate root `web/`.
- Do not modify transcription code or generated `studio/web_dist` by hand.
- Continue to use the canonical note store, patch history, autosave, live
  playback, MIDI and MusicXML paths.
- Keep mute/solo playback-only; exports should retain all tracks by default.
- Maintain backward-compatible defaults for old project JSON; default new
  track volume to 127.
- Track IDs must be stable and distinct from instrument/program, enabling
  multiple independent tracks with the same sound.
- Phase 9 recording and overdubbing is cancelled.

## Remaining work

1. Phase 9 recording and overdubbing is cancelled.
2. Phase 11A native track transfer and score-only project support are
   implemented; browser-level end-to-end coverage remains.
3. Phase 11B is implemented for partwise/timewise MusicXML and MXL, including
   selected-part import, placement/alignment, instrument/name/transpose choices,
   score-only creation, source timing maps and verified MuScriptor metadata.
   MusicXML tuplets are retained as exact performed durations; the canonical
   note model does not retain engraving-only tuplet ratios/spelling.
4. Phase 12 needs browser-level interaction coverage and explicit regression
   checks for separated-note MIDI/MusicXML/PDF output before it can be called
   fully complete.
5. Print-ready PDF enhancements and desktop packaging are deferred.

## Phase results

### Phase 1 — Instrument mixer (complete)

- Added optional `trackVolumes` project metadata, defaulting old projects and
  missing tracks to 127. Current instrument/legacy split names are the track
  keys until Phase 3 introduces stable track records.
- Added one 0–127 volume slider per instrument row. Changes are saved through
  the project autosaver and applied immediately to live synth channels using
  MIDI CC7; note velocities are not modified.
- MIDI export accepts a bounded volume field and emits CC7 only for
  non-default levels, preserving legacy default MIDI bytes. Same-program
  split tracks receive separate CC7 settings; MusicXML/PDF notation remains
  unaffected.
- Frontend tests/build: `Push-Location studio\web; npm test; Pop-Location` —
  20 files, 243 tests passed; `Push-Location studio\web; npm run build;
  Pop-Location` — passed (Vite emitted its existing large-chunk advisory).
- Backend tests: `.\.venv\Scripts\python.exe -m pytest -q
  studio\tests\test_tracks.py` — 11 passed.

### Phase 2 — Selection and context menus (complete)

- Added right-click note selection that preserves an existing group when the
  clicked note is already selected and narrows to the clicked note otherwise.
- Added context actions for whole-track selection, same/above/below pitch
  selection, semitone/octave transpose and deletion. Added `Shift+Up/Down`
  octave shortcuts. Existing marquee remains the pitch/time range selection
  mechanism.
- Transpose actions reject groups that would leave MIDI pitch bounds and omit
  unpitched drums.
- Tests: `Push-Location studio\web; npm test --
  src/editor/rollEditor.test.ts; Pop-Location` — 42 passed.
- Build: `Push-Location studio\web; npm run build; Pop-Location` — passed
  (same Vite large-chunk advisory).
- Context-menu actions for track routing and merge/split/velocity will be
  added with their dependent Phase 3/4 implementations.

### Phase 3 — Track reassignment (complete)

- Added project track records (`id`, display name, instrument, volume and
  optional pitch-range bounds) plus optional note `trackId`; legacy projects
  are normalized to stable `legacy:<instrument>` IDs while retaining the
  instrument alias for existing export/playback compatibility.
- `NoteStore` now includes track add/remove/update patches, so track creation,
  note reassignment and track setting edits can be undone/redone together.
- Added selected-note move-to-track, extract-to-new-track and copy-to-track
  operations. Extraction creates a distinct ID/name and carries the source
  volume; the sidebar supports dropping a dragged selection onto a track.
- Whole-track instrument changes preserve the source track and notes; if the
  selected instrument is already in use, the changed track receives an
  independent numbered instrument identity instead of merging into it.
- The instrument pane can add blank tracks and delete a track with its notes
  in an undoable edit. Piano-roll selection can also be copied to a new track.
- Split-track creation adds a stable track record in the same undoable patch.
  Retranscribed notes get track IDs before entering the canonical store.
- Tests: `Push-Location studio\web; npm test --
  src/editor/rollEditor.test.ts src/editor/noteStore.test.ts
  src/editor/tracks.test.ts; Pop-Location` — 3 files, 64 passed.
- Build: `Push-Location studio\web; npm run build; Pop-Location` — passed
  (same Vite large-chunk advisory).
- The existing instrument alias remains for legacy MIDI routing/export;
  stable track IDs now distinguish canonical notes and transfers.

### Phase 4 — Note transposition, merge and split (complete)

- Added arbitrary signed semitone transposition for selected notes, with
  whole-selection MIDI pitch validation and percussion exclusion; retained
  semitone/octave actions and added a numeric semitone entry plus `Ctrl+J`.
- Added same-pitch/same-track merge validation, earliest-note identity and
  velocity preservation, with confirmation warnings for long gaps, selected
  overlaps and conflicts with other same-track notes.
- Added clicked-position/playhead split operations on the snapped grid,
  preserving pitch, velocity, timing and track metadata, with minimum fragment
  length and drum guards. Boundary checks tolerate floating-point representation
  at the minimum duration.
- Per-note velocity now flows through project/export models, live playback and
  Studio MIDI export without changing track volume. Studio request models own
  these optional fields; `muscriptor/server.py` remains unchanged.
- Tests: `npm --prefix studio/web test --
  src/editor/noteOperations.test.ts src/editor/rollEditor.test.ts
  src/export.test.ts` — 3 files, 54 passed; backend
  `.\.venv\Scripts\python.exe -m pytest -q studio\tests\test_tracks.py` —
  14 passed.
- Build: `npm --prefix studio/web run build` — passed; Vite reported its
  existing large-chunk advisory.

### Phase 5 — Whole-song transposition and instrument ranges (complete)

- Added whole-song semitone and source/target-key transposition with shortest,
  upward and downward interval choices. It preserves note timing, velocity and
  track identity, excludes drums, updates an explicit project key, and lets the
  existing delayed analysis refresh detected keys/chords. Explicit key changes
  travel with the same undo/redo patch as note pitches.
- Added MIDI pitch-bound validation (no clamping) and a preview warning/confirm
  step for resulting notes outside instrument ranges.
- Added configurable lower/upper MIDI bounds, out-of-range note selection and
  red roll outlines. Standard defaults include the requested minima; practical
  instrument-specific upper defaults are also provided, and can be overridden
  or cleared in the range dialog.
- Added previewable octave folding that preserves pitch class and applies as a
  single undoable note patch. Manual octave shifts remain available through
  the editor shortcuts/context menu; changing instruments never changes note
  pitches automatically.
- Tests: `npm --prefix studio/web test --
  src/editor/instrumentRanges.test.ts src/editor/songTranspose.test.ts
  src/editor/rollEditor.test.ts src/editor/tracks.test.ts` — 4 files,
  64 passed.
- Build: `npm --prefix studio/web run build` — passed; Vite reported its
  existing large-chunk advisory.

### Phase 6 — Persistence, playback and export integration (complete)

- Confirmed canonical `NoteStore` edits flow through the project autosaver and
  `ProjectStore`'s JSON round-trip without dropping note `trackId`/velocity,
  track ranges, mixer values or the chosen key; legacy project hydration still
  supplies defaults.
- Confirmed live audio reschedules edited notes through `AudioEngine.seek`,
  which stops active synth voices, cancels old events and schedules the current
  note set. Note velocity is used by live playback; MIDI volume/velocity are
  carried into both MIDI and score-generation MIDI. Offline synth rendering
  consumes the exported MIDI, and score rendering receives the current project
  notes/key/chords rather than transcription snapshots.
- Added backend regression coverage for editor metadata persistence, note
  velocity/track volume reaching score MIDI, and sustained notes crossing bar
  boundaries as one MIDI event for MuseScore engraving/ties.
- Full tests: `npm --prefix studio/web test` — 24 files, 274 passed;
  `.\.venv\Scripts\python.exe -m pytest studio/tests -q` — 314 passed.
- Generated score output retains independent track aliases for same-program
  tracks; stable IDs remain the canonical identity for note reassignment.

### Phase 7 — Sheet music measure selection (complete)

- Inspected OSMD rendering and confirmed reliable note-ID mapping is not
  available in the current generated MusicXML view. Implemented the plan's
  fallback: right-click a rendered measure (or chord diagram) to select its
  measure span, seek to its start, and return to the piano roll with that range
  selected. Negative lead-in bars and audio-end bounds are clamped for playback.
- Added and tested `measureRangeAt` to map score time back to its measure span.
- Tests: `npm --prefix studio/web test -- src/score.test.ts` — 31 passed.
- Build: `npm --prefix studio/web run build` — passed; Vite reported its
  existing large-chunk advisory.

### Phase 8 — Assisted cleanup (complete)

- Added a cleanup preview for nearby same-pitch merges, short-note deletion,
  low-velocity deletion, duplicate-overlap identification, out-of-range
  identification, and quantizing the current selection.
- Merge/removal options require an explicit browser confirmation after preview;
  all applied changes share one undo step. Drum hits are excluded from merge,
  short-duration filtering, duplicate overlap warnings, and range analysis.
- Quantization shifts selected note onsets to the nearest grid step while
  preserving duration and onset delay. Duplicate and out-of-range findings can
  be selected for manual review; out-of-range notes are already red-outlined in
  the roll.
- Tests: `npm --prefix studio/web test --
  src/editor/cleanup.test.ts src/editor/noteOperations.test.ts
  src/editor/rollEditor.test.ts` — 3 files, 57 passed.
- Build: `npm --prefix studio/web run build` — passed; Vite reported its
  existing large-chunk advisory.

### Phase 10 — Custom playback instruments and ukulele (complete)

- Added playback-only custom instrument definitions and an import/preset
  chooser using the existing SpessaSynth engine. SoundFont bytes remain in
  browser IndexedDB; projects persist references and selected bank/program.
  Missing local SoundFonts retain the configured GM fallback.
- Custom tracks preserve identity and mixer/note-editing behavior through
  project persistence, playback and export. MIDI uses configurable GM fallback
  programs, MusicXML keeps custom part names, and offline rendering routes
  named MIDI tracks to imported presets.
- Added the built-in Ukulele definition with treble clef, G4-C4-E4-A4 standard
  tuning, low-G alternative, 15-fret default, configurable fret count/range and
  nylon-guitar fallback program 24. Existing four-string tab/chord support now
  honors the configured fret limit.
- Fixed offline custom-preset matching to read MIDI track-name meta events;
  SpessaSynth's parsed track `name` property was empty for the exported MIDI
  fixture, so matching that property alone skipped preset routing.
- Tests: `npm --prefix studio/web test` — 26 files, 283 passed;
  `.\.venv\Scripts\python.exe -m pytest studio/tests -q` — 322 passed.
  Focused custom-instrument frontend tests — 43 passed; focused backend
  engraving/tab/export tests — 113 passed.
- Build: `npm --prefix studio/web run build` — passed; the existing Vite
  large-chunk advisory remains. No dependencies were installed and no
  transcription model/engine changes or remote pushes were made.

### Print-ready PDF export (deferred)

- Investigated `studio/engrave.py`, `studio/app.py`, `studio/models.py`,
  `ExportPanel.tsx`, `ScoreView.tsx`, `ScoreOptions.tsx`, `export.ts`,
  `test_engrave.py` and `test_score_routes.py` before planning implementation.
- Existing `/studio/api/score/pdf` builds a MIDI from the current editor request,
  engraves MusicXML through MuseScore, then returns a ZIP containing the full
  score and individual part PDFs (plus optional tablature PDF and MusicXML).
  This pipeline preserves notation and should remain the vector-PDF source.
- A4/Letter support meets the requested paper-size scope. Remaining print
  limits: fixed 0.59-inch margins, no orientation, staff scaling, manual
  page/system breaks, page-number/title/composer controls, or persisted print
  settings. `ExportPanel` offers A4/Letter and a ZIP download/list; `ScoreView`
  is a scrolling OpenSheetMusicDisplay SVG view, not a MuseScore-paginated
  print preview.
- Score request schemas are in `studio/app.py` (`ScoreRequest.page` currently
  accepts only `a4` or `letter`); `studio/models.py` is model lifecycle code,
  not export schema. Project settings should be persisted through the existing
  project document/autosave flow.
- Detailed scope, recommended locations and tests are in
  `ADVANCED_EDITOR_PLAN.md`. No PDF feature code has been implemented.

### BUG-002 — Ukulele tablature PDF crash (fix implemented)

- Root cause: tab generation matched a custom display-name part, then
  `tabbed_copy` performed a second lookup without the display name and tried to
  index `None` in the MusicXML part list. Unplayable notes were a separate
  concern, not the cause of the exception.
- `find_part` now prefers an exact requested part name and only uses an
  instrument alias when it uniquely identifies a part. `tabbed_copy` retains
  and reuses the exact matched XML element.
- Tablature conversion reports dropped notes and the PDF ZIP includes a
  `tablature-warning.txt`; those notes remain in standard notation.
- Regression tests cover custom part names and stable part selection. MuseScore
  was not installed in this environment, so actual engraving integration
  could not be exercised.

### Phase 11A — Native track transfer and score-only projects (implemented)

- Added versioned `.mustrack` JSON serialization based on canonical project
  notes, tracks, custom instrument definitions and SoundFont references.
  Exports can include selected tracks or the current note selection and omit
  source audio/model data.
- Added direct import from another saved Studio project, native-file import,
  source-track selection, editable destination names/instruments, elapsed or
  tempo-grid timing, original/cursor/measure/end placement, and transposition.
  Imported note/track IDs and playback aliases are unique; same-instrument
  tracks keep independent playback/mixer routing.
- The merge adds tracks and notes in one `NoteStore` patch. Imported custom
  definitions/references participate in the patch's undo/redo effect and use
  existing playback routes; absent SoundFonts are reported and fall back to
  configured GM programs.
- Added score-only project creation and loading without an audio file. The
  existing note store, autosave, synth playback and score/MIDI export remain
  the data path.
- Focused frontend transfer tests: 8 passed. Full backend suite:
  `.\.venv\Scripts\python.exe -m pytest studio/tests -q` — 332 passed.
- Full frontend suite: `npm --prefix studio/web test` — 27 files, 291 passed.
  Production build: `npm --prefix studio/web run build` — passed; Vite's
  existing large-chunk advisory remains. `git diff --check` passed.

### Phase 11B — MusicXML/MXL import (implemented)

- Expanded the bounded stdlib parser for partwise/timewise XML and MXL,
  divisions, chords/rests, voices, backup/forward, pickup measures, ties from
  both tie encodings, tuplets' performed durations, part transposition,
  tempo/meter/key changes and unpitched percussion. XML declarations/entities,
  traversal paths, archive entry counts, compressed/uncompressed sizes and
  note/part counts are bounded or rejected.
- The import dialog supports selecting parts, assigning names and GM programs,
  semitone transposition, original/measure/cursor/end placement, and either
  destination-beat alignment or source elapsed timing. Repeated imports append
  independent tracks without replacing destination notes; each import is one
  undoable NoteStore patch, including source-map/custom-instrument metadata.
- Added audio-free project creation directly from MusicXML/MXL. Imported
  tempo changes are converted to note seconds and represented in the beat grid
  where feasible; source tempo/meter/key maps are persisted. Existing project
  meter/key remain authoritative and mismatches are warned.
- MusicXML exports now carry a versioned, compressed native metadata field
  under standard `identification/miscellaneous`. A normalized score signature
  prevents stale metadata from overriding edited notation. Matching imports
  can restore stable IDs, exact source notes/velocity, mixer/custom-instrument
  data and source grid; missing/invalid/stale data falls back to MusicXML.
- Tuplet ratios and enharmonic spelling are not separate canonical note fields;
  durations and sounding MIDI pitches are preserved. Other notation tools can
  ignore or strip MuScriptor metadata without invalidating the standard score.
- Targeted backend tests: `.\.venv\Scripts\python.exe -m pytest
  studio\tests\test_musicxml_import.py studio\tests\test_score_routes.py -q` —
  54 passed. Targeted frontend tests: `npm --prefix studio/web test --
  src/editor/musicXmlImport.test.ts src/editor/trackFile.test.ts` — 13 passed.
- Full frontend: `npm --prefix studio/web test` — 30 files, 307 passed.
  Full backend: `.\.venv\Scripts\python.exe -m pytest studio\tests -q` —
  348 passed. Production build: `npm --prefix studio/web run build` — passed;
  Vite emitted its existing chunk-size advisory.

### Phase 12 — Instrument validation and voice separation (core implemented)

- Added per-track maximum-polyphony settings with instrument defaults
  (voice/string examples) and explicit unlimited mode. Overlap analysis uses
  note intervals and treats end/start contacts as non-overlapping.
- Exposed out-of-range, excessive-overlap, pitch-threshold and string-chord
  selection from the active instrument sidebar and piano-roll context menu.
  The analysis dialog also previews/applies octave folding through the existing
  range correction and undo path.
- String playability uses `studio.fretboard`'s exact string/fret fingering
  search, not note count alone. New validation and separation API routes report
  impossible combinations without deleting notes; standard, Drop-D, bass,
  standard ukulele and low-G ukulele tunings are supported.
- Added deterministic beam-search voice assignment using interval capacity,
  melodic movement, rhythmic continuity and voice-crossing penalties. Modes
  include highest/lowest extraction, N voices, automatic count, melody/harmony
  thresholding and playable-string partitioning. The preview reports ambiguous
  assignments and unplayable pitches, auditions each proposed voice, permits
  destination instrument/name assignment, and can retain a muted backup.
- Applying a separation updates the canonical `NoteStore` in one undoable
  patch. Original note IDs, pitch, start, end and velocity are retained; backup
  copies get unique IDs. Track polyphony and muted-backup metadata survive
  project/native-track serialization.
- Focused frontend tests cover overlapping intervals, touching endpoints,
  crossing voices, sustained overlaps, melody/harmony, five-note ukulele and
  seven-note guitar distribution, conflicts, note conservation, undo/redo and
  native-track metadata. Backend tests cover exact fretability, invalid
  intervals and physical string-partitioning.

### Project naming and native export access

- The project title in the top bar is now an inline rename control. Renames
  trim/validate the new name and persist through the existing project autosaver.
- The standard Export panel now includes `.mustrack` export with independent
  track selection and optional selected-note-only export. It uses the same
  versioned native schema as Track Transfer and includes current notes and
  relevant custom-instrument/SoundFont metadata.

### Project tempo/meter controls and rebrand

- The Transport keeps meter controls visible for score-only projects without
  a beat grid and exposes an editable project BPM. Choosing meter creates a
  regular 120 BPM grid when none exists; setting tempo creates a grid at the
  entered BPM. Both changes preserve note timestamps and autosave through the
  existing project document path.
- Setting tempo on a variable grid makes it fixed and clears tracked beat
  positions; the persisted tempo map is updated to the selected BPM.
- Rebranded app headings, browser title, placeholder page, README and
  install/launch messages as **MuScriptor Studio Remix**; renamed the private
  frontend package consistently.
- Tests: `npm --prefix studio/web test` — 30 files, 310 passed.
- Build: `npm --prefix studio/web run build` — passed; the existing Vite
  large-chunk advisory remains.

### Track-pane management and independent instrument changes

- Added blank-track creation and per-track deletion to the instrument pane;
  deleting a part removes its notes and track record in one undoable edit.
- Added **Copy selection to new track** in the piano-roll context menu.
- Changing a track to an instrument already in use now assigns a separate
  numbered instrument identity, such as `violin#2`, rather than merging parts.
- Updated the README and development record with these track-management
  behaviors.

### Song-wide chord accompaniment and source-audio level

- Added a **Song Chords** action that reruns chord analysis over all current
  project notes, then creates a quiet acoustic-guitar track with simple
  root-position chord tones. The detector's supported chord qualities are
  retained; unsupported or invalid spans are skipped. The new notes and track
  are one undoable edit.
- Added an independent imported-audio level control to the transport. Its
  40-percent default is applied separately from the recording/MIDI balance and
  also applies in stereo-split playback.
- Documented both controls in the README.

## Latest verification

- Frontend: `npm --prefix studio/web test` — 34 files, 320 passed.
- Backend: `.\.venv\Scripts\python.exe -m pytest studio/tests -q` — 340
  passed.
- Production build: `npm --prefix studio/web run build` — passed; Vite's
  existing large-chunk advisory remains.
- Whitespace: `git -c core.whitespace=cr-at-eol diff --check` — passed.
- A trailing-whitespace scan of the files changed for this work found no
  matches.
- No dependencies were installed for this work, the transcription engine/model
  was not modified, and nothing was pushed remotely.

Phase 11 is not complete. Its MusicXML semantic/placement gaps remain ahead of
Phase 12 browser and export integration checks. Update this log after each
phase with implementation details, test commands/results, decisions and
remaining work so another session can resume safely.
