# Advanced Editor Architecture Review

## Scope and baseline

This review covers `studio/web` and the `studio/` backend, as requested. The
separate root `web/` application and transcription implementation are not
targets for editor changes. No transcription-engine changes are required.

The feature branch is `feature/advanced-score-editor`. The baseline was run
before feature implementation:

| Suite | Command | Result |
|---|---|---|
| Frontend | `Push-Location studio\web; npm test; Pop-Location` | 19 files, 242 tests passed |
| Backend | `.\.venv\Scripts\python.exe -m pytest -q studio\tests` | 307 passed |

The frontend test dependencies were absent initially. `npm ci` in
`studio\web` installed the already-locked dependencies; no package manifest
was changed. npm reported one high-severity audit finding and a skipped
optional native install script for `gl`; these did not prevent Vitest running.

## Existing architecture and data flow

- `studio/web/src/api.ts` defines the frontend `ProjectDoc` and
  `ProjectNote`. The backend project endpoints return and accept JSON
  documents; `studio/projects.py` stores them as `project.json`, preserving
  unknown document fields when updating while protecting server-owned fields.
- `useProject` (`studio/web/src/hooks/useProject.ts`) loads a project, creates
  one `NoteStore`, and subscribes to it. Each store change updates the visible
  piano roll, replaces the live playback schedule, refreshes the React notes
  state, marks autosave dirty, and schedules key/chord analysis.
- The `NoteStore` is the canonical in-memory note list. It indexes by note ID,
  applies immutable add/remove/update patches, keeps a 500-step undo/redo
  history, and notifies subscribers. Patch effects support associated
  non-note state changes.
- Stored note times are transcription/stream times. Roll display and playback
  subtract `beat_grid.onset_delay`; edits convert back before persistence.
- The piano roll is a canvas (`PianoRollCanvas`/`pianoroll.ts`). `RollEditor`
  handles pointer gestures and keyboard edits; `hitTest.ts` indexes notes by
  time bucket; `gestures.ts` provides selection, move/resize, copy/paste, pitch
  lock and replacement helpers.
- `Autosaver` debounces edits, serializes saves and retries failures. Closing a
  project flushes pending work. Project files are loaded and saved through the
  Studio API, with old optional document fields supported by frontend defaults.
- `AudioEngine` uses Tone transport plus `spessasynth_lib` and the local
  MuseScore soundfont. It assigns MIDI channels by the note's `instrument`
  string, maps split names to their base GM program, schedules note-on/off
  pairs, and re-schedules after seek or edits. `ProjectScreen` computes mute
  and solo audibility; the engine applies mute to active synth channels.
- MIDI and sheet exports use the current canonical notes in `ExportPanel`.
  MIDI is sent to `/studio/api/export`; backend `studio/tracks.py` routes
  split-name notes through spare programs and restores their program/name in
  the written MIDI. MusicXML and score/PDF generation also start from the
  supplied notes, generate MIDI through the same export path, then use
  MuseScore via `studio/engrave.py` to create MusicXML. The backend adds key,
  chord and optional tab information. Sync data is generated from that exact
  MusicXML.
- `ScoreView` renders MusicXML using OpenSheetMusicDisplay. It maps clicks to
  measure/time boxes for seeking, not to note IDs. It currently has no
  editable notation state. The safe fallback is measure selection/navigation
  that opens the corresponding piano-roll time range.
- The frontend build is Vite + TypeScript. `studio/web/vite.config.ts` outputs
  to `studio/web_dist`; generated files must be produced only by the build,
  never edited manually.

## Current note and track data structures

`ProjectNote` currently has only `{ id, instrument, pitch, start, end }`.
`instrument` serves simultaneously as the track key, display identity,
playback routing key and export instrument name. A split track is represented
by a synthetic string such as `acoustic_guitar#2`; `baseInstrument` maps it to
the base instrument/program. There is no independent `Track` record, stable
track ID, custom name, track volume, or persisted mute/solo state.

The project document holds notes plus beat-grid, key, meter, transcription
status and optional fretboard preferences. No editor-specific track metadata
is present. `ProjectStore` is generic JSON storage rather than a strict
project-schema migration layer.

## Existing requested functionality

- **Selection:** single-note selection, Shift-click toggle, drag marquee,
  selected-note dragging and basic Delete/copy/paste/arrow nudging exist.
  Selection is limited to the active instrument string.
- **Undo/redo and persistence:** note patches are undoable and trigger the
  same autosave/playback/export path.
- **Track splitting:** a heuristic marks a likely solo and lets users correct
  marks before moving notes into a `#N` track. It is one undo step.
- **Instrument reassignment:** `changeInstrument.ts` moves every note from a
  source instrument string to another pitched instrument in one undoable
  patch; changing to an instrument already present merges notes. Drum
  reassignment is intentionally prevented.
- **Mixer:** per-instrument mute and multi-solo controls already exist and
  affect playback and score visibility. No volume control exists.
- **Exports and playback:** MIDI/audio playback, offline MIDI rendering,
  MusicXML/score/PDF, tempo/meter handling, and current-note export exist.
  Editing while playing calls `replaceNotes` and restarts the synth schedule.
- **Sheet music:** measure/time seeking, key signatures, chord symbols, tab,
  and synced score exports exist; notation-to-note selection does not.

## Missing functionality

- Per-track volume persisted in projects and MIDI (without rewriting note
  velocity); independent routing for any two tracks with the same instrument.
- Stable track identity and editable track metadata, distinct from instrument
  program names. Existing split suffixes are names, not an identity model.
- Note context menu and commands for reassignment/extraction/copying, pitch
  selection helpers, transpose, merge/split, velocity editing and deletion.
- Track-wide, pitch-range and time-range selection; drag-to-track transfer.
- Validated arbitrary semitone/octave transpose; merge conflict/gap handling;
  cursor/grid note splitting.
- Whole-song transpose/key-signature/chord updates, configurable instrument
  ranges and previewable octave folding.
- Cross-checking every edit through reload, live/offline playback and exports;
  edits to canonical data need to persist in every consumer.
- Editable sheet-note selection mapping. If mapping stable note identities
  through MuseScore/OSMD cannot be reliable, provide measure selection and
  navigation to the piano roll instead.
- Previewable/confirmable cleanup operations for fragments, short/quiet,
  duplicate, out-of-range and quantized notes.
- Phase 9 composition/recording workflow is explicitly deferred.

## Recommended implementation locations

- Types, track catalog, legacy project hydration and export adapters:
  `studio/web/src/api.ts`, `studio/web/src/hooks/useProject.ts`, and a focused
  `studio/web/src/editor/tracks.ts`.
- Undoable track settings and edit transactions:
  `studio/web/src/editor/noteStore.ts`, with track-aware patch helpers and
  unit tests alongside `noteStore.test.ts`, `splitTrack.test.ts`, and
  `changeInstrument.test.ts`.
- Mixer UI and playback routing:
  `studio/web/src/components/Instruments.tsx`,
  `studio/web/src/screens/ProjectScreen.tsx`,
  `studio/web/src/audio.ts`; preserve one channel per track for distinct
  volume/mute/solo and handle channel exhaustion explicitly.
- Selection and note operations:
  `studio/web/src/editor/gestures.ts`, `rollEditor.ts`, `hitTest.ts`,
  `PianoRollCanvas.tsx`, `Toolbar.tsx`, plus focused editor tests.
- Song transposition/ranges/cleanup:
  focused pure helpers under `studio/web/src/editor/` and dialogs/panels under
  `studio/web/src/components/`; expose operations through `ProjectScreen.tsx`
  and canonical `NoteStore` patches.
- MIDI volume and per-track export:
  `studio/web/src/export.ts`, `studio/web/src/components/ExportPanel.tsx`,
  `studio/app.py`, `studio/tracks.py`, and export tests. Use MIDI CC7 per
  track/channel; retain note velocities.
- MusicXML ties/key/chords and score selection:
  `studio/engrave.py`, `studio/app.py`, `studio/web/src/score.ts`,
  `studio/web/src/components/ScoreView.tsx`; if stable note ID mapping is not
  available from the notation render, implement the specified measure/time
  selection fallback rather than a parallel note store.
- Validation and compatibility:
  frontend editor/API tests and backend `studio/tests/test_projects.py`,
  `test_tracks.py`, `test_score_routes.py`, and `test_engrave.py`.

## Required data-model changes

Introduce a project-level track catalog with a stable unique ID, editable
display name, instrument/program, volume (0–127), and any track-level mixer
state intended to persist. Notes should carry a stable `track_id`; do not
infer track identity from instrument names or GM program. Preserve the current
`instrument` field as a compatibility/export adapter during migration if
needed. Hydrate older documents by making one track per distinct legacy
`instrument` value, using deterministic or generated IDs once and persisting
the migrated catalog on save. Default missing volume to 127. Keep mute/solo
session-local unless the product later explicitly requires their persistence.
Represent instrument changes as track metadata changes; represent track
creation/deletion and note reassignment in one reversible transaction.

For MIDI, encode track volume as CC7 before notes in each track/channel and
keep velocities unchanged. Export must preserve tracks sharing a program by
assigning them distinct channels/tracks and restoring their common program.
MusicXML is generated from the same edited canonical project; ties across
measures remain notation fragments of a single sustained note.

## Potential compatibility problems

- Old documents have only `instrument`; newer code must tolerate absent track
  arrays/IDs/volume and must not drop unknown fields on save.
- Existing split names (`#2`) are treated as both track names and instrument
  program aliases by frontend/backend. Migration must preserve their actual
  base sound, labels, colors, tab choice, and MIDI part naming.
- MIDI channel 9 is reserved for drums and the live synth currently has only
  13 melodic channels; sharing a channel would incorrectly couple volume,
  mute or program. Track identity makes this more visible and requires a clear
  routing/exhaustion policy.
- MIDI export schemas validate pitches and instrument ids; unknown/custom
  track IDs must be mapped back to valid instrument names before calling the
  existing endpoint.
- Mute/solo currently filters playback and sheet score, while default exports
  include all notes. Keep this distinction; volume must export, mute/solo must
  not.
- Stored time includes `onset_delay`; split/merge/transpose/sweep selection
  and range operations must preserve this time convention.
- MuseScore and OSMD may split sustained notes into tied notation fragments;
  do not mistake those fragments for independent canonical note IDs.
- `ScoreView` is lazily imported and may encounter stale Vite bundles; preserve
  its stale-build recovery and do not edit `studio/web_dist` directly.

## Baseline results and commands

- Frontend tests: `Push-Location studio\web; npm test; Pop-Location` —
  **19 files passed, 242 tests passed**.
- Backend tests: `.\.venv\Scripts\python.exe -m pytest -q studio\tests` —
  **307 passed**.
- Frontend build: `Push-Location studio\web; npm run build; Pop-Location`
  (`tsc --noEmit && vite build`).
- No backend build step is configured; its verification is the pytest suite.

## Phased implementation plan

1. **Instrument mixer:** add compatible track metadata/volume defaults;
   implement per-track synth gain/CC7 routing and a 0–127 mixer slider. Tests:
   volume clamping, independent same-program tracks, immediate playback
   change, project reload defaults, CC7 in MIDI, and unchanged note velocity.
2. **Selection/context menu:** expose selected IDs and add note/track/range
   selection plus context actions and keyboard shortcuts. Tests: right-click
   selection preservation, marquee/track/range selection, menu actions, and
   undo behavior.
3. **Track reassignment:** move/extract/copy selected notes and drop onto a
   destination track; use stable IDs and create track + notes as one patch.
   Tests: preserving all note fields, same-instrument targets, atomic
   undo/redo, and legacy split migration.
4. **Transpose/merge/split:** add validated pitch edits, same-track/same-pitch
   merge with gap/overlap checks, cursor/grid note split, and MusicXML tie
   regression. Tests: MIDI boundaries, percussion exclusion, conflict cases,
   duration/velocity preservation, undo, and tie output.
5. **Global transpose/ranges:** add major/minor source/target-key interval
   calculation, one-step whole-song edits, key/chord refresh and configurable
   range selection/octave-fold preview. Tests: shortest/up/down intervals,
   drums unchanged, out-of-range warnings, octave-fold pitch classes, undo.
6. **Persistence/export integration:** exercise autosave/reload, playback
   replacement, offline render, MIDI, MusicXML and score rendering from the
   canonical project. Tests: end-to-end edited-note payloads, settings/volume,
   no stuck-note regression, old project defaults and export track identity.
7. **Sheet music editing:** attempt rendered-note mapping only if stable note
   identity can be established; otherwise add measure selection/navigation
   into the roll. Tests: measure-to-time mapping, selection synchronization,
   tied-note behavior/fallback and no duplicate notation state.
8. **Assisted cleanup:** provide a preview and explicit confirmation for
   cleanup operations. Tests: detection results, no change before confirm,
   one-step undo/redo, quantize selection and duplicates/out-of-range edges.
9. **Future composition workflow:** explicitly deferred by the plan; do not
   implement in this task.
