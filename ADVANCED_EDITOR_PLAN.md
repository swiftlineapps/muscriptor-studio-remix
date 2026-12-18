# MuScriptor Studio Remix — Advanced Editor

## Objective

Extend MuScriptor Studio Remix into a capable MIDI and sheet music arrangement editor for personal use. Transcription quality is already satisfactory. Focus on correcting and arranging detected notes rather than improving AI inference.

Repository: `E:\Users\Lillemt\source\repos\MuScriptor`

Branch: `feature/advanced-score-editor`

Environment: Windows, Python 3.14, NVIDIA RTX A4000 8GB, React/TypeScript, Vite, Python backend.

## Development rules

- Preserve the existing transcription engine.
- Extend existing architecture rather than duplicating functionality.
- Inspect source and tests before implementing.
- Reuse existing note store, selection, undo/redo, autosave, playback and export infrastructure.
- All musical edits must be undoable, persistent and reflected in playback, MIDI and MusicXML exports.
- Preserve backward compatibility with existing projects.
- Support multiple tracks using the same instrument.
- Do not manually edit generated `studio/web_dist` files. Rebuild using existing tooling.
- Focus on `studio/web`, not the separate root `web` application.
- Avoid unnecessary dependencies and unrelated refactoring.
- Run tests after each phase.
- Do not push remotely or modify downloaded models, credentials or personal recordings.

## Phase 0 — Architecture investigation

Inspect these existing modules and their tests:

Frontend (`studio/web/src/`):
- `editor/noteStore.ts`
- `editor/rollEditor.ts`
- `editor/gestures.ts`
- `editor/hitTest.ts`
- `editor/changeInstrument.ts`
- `editor/splitTrack.ts`
- `editor/autosave.ts`
- `components/PianoRollCanvas.tsx`
- `components/Instruments.tsx`
- `components/ScoreView.tsx`
- `hooks/useProject.ts`
- `hooks/useAudioEngine.ts`
- `hooks/useEditorKeys.ts`
- `screens/ProjectScreen.tsx`
- `audio.ts`, `renderAudio.ts`, `export.ts`, `score.ts`, `api.ts`

Backend (`studio/`):
- `app.py`, `models.py`, `projects.py`, `tracks.py`
- `instruments.py`, `engrave.py`, `sync.py`

Inspect package.json, Vite configuration and existing build scripts.

Determine existing note/track structures, selection, undo, track splitting, playback, persistence and export behavior. Identify functionality that already exists.

Run baseline tests. Document findings and implementation locations in `ARCHITECTURE_REVIEW.md`.

## Phase 1 — Instrument mixer

Add independent volume, mute and solo controls to each track.

- Volume range 0–127.
- Prefer MIDI CC7 or equivalent independent synthesis routing.
- Do not permanently modify note velocities.
- Volume changes should work during playback.
- Tracks sharing an instrument must have independent volume.
- Persist volume in project files and MIDI exports.
- Mute/solo should affect playback, not default exports.
- Support multiple soloed tracks.

## Phase 2 — Selection and context menus

Extend existing piano-roll selection.

Support individual notes, multiple notes, marquee selection, entire tracks, pitch ranges and time ranges.

Right-clicking a selected note preserves the selection. Right-clicking an unselected note selects it.

Context menu:
- Move to track
- Extract to new track
- Copy to track
- Transpose
- Octave up/down
- Merge notes
- Split note
- Set velocity
- Select same pitch
- Select above/below pitch
- Delete

Reuse existing keyboard shortcuts where possible. Suggested additions: arrows for semitone shifts, Shift+arrows for octave shifts, Ctrl+J for merge.

## Phase 3 — Track reassignment

Allow selected notes to move to an existing track or be extracted into a new track.

Primary interaction: right-click and select destination.

Secondary interaction: drag selected notes onto a track in the instrument sidebar.

Preserve pitch, onset, duration, velocity and metadata. Only track assignment changes.

Use stable track IDs, not instrument names or MIDI program numbers.

Investigate existing `splitTrack.ts` before creating new functionality.

New tracks need a name, instrument, unique identity, independent playback routing and mixer settings.

Track creation and note extraction must be one undoable transaction.

Example: move incorrectly identified bass notes from guitar to bass, or extract backing vocals into a separate vocal track.

## Phase 4 — Note transposition, merge and split

### Selection transposition

Transpose selected notes by arbitrary signed semitones, including ±12 for octave shifts.

Preserve timing, velocity, duration and track assignment.

Reject invalid MIDI pitches outside 0–127. Do not silently clamp.

Exclude unpitched percussion by default.

### Merge

Merge selected same-pitch notes on the same track into one sustained note.

Start = earliest selected start.
End = latest selected end.
Velocity = earliest note's velocity unless an existing convention applies.

Fill small intervening gaps. Warn before filling large gaps or creating conflicting overlaps.

Reject mixed pitches or tracks.

MusicXML must generate appropriate ties across measures.

### Split

Split a note at the clicked position, playback cursor or snapped grid position.

Preserve pitch, velocity and total duration. Reject zero-length fragments.

## Phase 5 — Global transposition and instrument ranges

### Entire-song transposition

Provide a dialog for signed semitone transposition or source-key-to-target-key transposition.

Support major/minor keys and shortest/upward/downward intervals.

Transpose all pitched tracks by the same interval. Preserve rhythm, tempo, meter and harmonic relationships.

Update key signatures and chord symbols. Exclude unpitched percussion.

Warn about invalid MIDI pitches and instrument ranges.

Apply as one undoable transaction.

### Instrument ranges

Highlight and select notes outside configurable instrument ranges.

Standard minimum MIDI pitches:
- Bass guitar: E1 = 28
- Cello: C2 = 36
- Guitar: E2 = 40
- Viola: C3 = 48
- Violin: G3 = 55
- Piano: A0 = 21

Support configurable upper/lower bounds.

Allow manual octave shifts and optional automatic octave folding into range.

Preview automatic corrections. Preserve pitch classes. Never silently correct notes on instrument reassignment.

Example: select cello notes below C2 and shift them upward one octave.

## Phase 6 — Persistence and export

Verify all editing operations integrate with:
- Existing undo/redo.
- Autosave and project reload.
- Live MIDI playback.
- Offline audio rendering.
- MIDI export.
- MusicXML export.
- Sheet music rendering.

Use the edited canonical project as the source of truth, not stale transcription data.

Preserve tempo, meter, measures and timing.

Prevent stuck notes when editing during playback.

Use backward-compatible defaults for new project fields.

## Phase 7 — Sheet music editing

Investigate existing OpenSheetMusicDisplay integration.

Map rendered notation to canonical note IDs.

Clicking a sheet note should select the corresponding piano-roll note. Right-click should expose the same editing commands.

Tied notation fragments should map to their underlying sustained note.

Do not create a separate editable notation state.

If reliable note mapping is impractical, implement measure selection and navigation to the piano roll first.

## Phase 8 — Assisted cleanup

Add optional previewable operations:
- Merge nearby same-pitch fragments.
- Remove notes shorter than a threshold.
- Remove notes below a velocity threshold.
- Identify duplicate overlapping notes.
- Identify out-of-range notes.
- Quantize selected notes.

Never automatically delete or merge notes without confirmation.

## Phase 9 — Recording and overdubbing (cancelled)

Do not implement this workflow. Combining independently transcribed parts is
handled through Phase 11 native track transfer and MusicXML import instead.

## Testing and acceptance

Use existing test frameworks and synthetic note fixtures. AI inference should not be required for editor tests.

Test every operation, undo/redo, persistence, playback and export.

Final integration scenario:
1. Reduce guitar volume.
2. Move incorrectly assigned guitar notes to bass.
3. Extract backing vocals into a new track.
4. Reassign bass to cello.
5. Select notes below C2 and octave-shift them.
6. Merge three fragmented sustained notes.
7. Transpose the entire song up two semitones.
8. Verify percussion remains unchanged.
9. Export MIDI and MusicXML.
10. Save and reopen.

## Phase 10 — Custom playback instruments and ukulele (future phase)

Begin only after Phases 0–8 and final integration are complete. Do not modify
the AI transcription model or make custom playback instruments valid
transcription classes.

### Custom instruments and SoundFonts

- Decouple manually assigned playback instruments from the model's recognized
  instrument classes. Keep transcription hints restricted to model-supported
  classes; custom choices belong in the existing track/playback instrument
  chooser.
- Reuse the existing SpessaSynth integration in `studio/web/src/audio.ts` and
  `studio/web/src/renderAudio.ts`; do not introduce a second playback engine.
- Let users import local SF2 SoundFonts, enumerate available banks/program
  presets, and select a preset for a custom instrument.
- Persist custom instrument definitions and durable SoundFont references.
  Store imported file data in browser-managed persistent storage rather than
  assuming a local filesystem path remains accessible after reload.
- Handle removed, inaccessible, invalid or unsupported SoundFonts/presets
  gracefully, with a clear fallback or recovery action.
- Support independent track volume, mute and solo, plus existing track moves,
  note edits, undo/redo, persistence and export behavior.
- Include custom presets in live playback and offline audio rendering.
- Preserve custom instrument names in MusicXML. For standard MIDI export, allow
  a configurable General MIDI fallback program for each custom instrument.
- Keep custom playback metadata out of the transcription engine and its
  recognized-instrument registry.

### Built-in ukulele definition

- Add a playback/notation instrument definition named **Ukulele**, with a
  treble clef, configurable playable range and configurable fret count.
- Standard tuning: G4, C4, E4, A4; alternative tuning: G3, C4, E4, A4.
- General MIDI fallback: Acoustic Guitar (nylon), zero-indexed program 24.
- Support four-string tablature and chord diagrams where available.
- Keep the chosen tuning, fret count, range, SoundFont preset and fallback
  program with the persisted instrument/track definition.

### Existing integration points to extend

- `studio/instruments.py` and `InstrumentChooser.tsx` / `InstrumentPicker.tsx`
  currently serve transcription suggestions and model-supported hints; keep
  custom playback instruments separate from this AI-conditioning flow.
- `studio/fretboard.py` already defines `ukulele` and `ukulele_low_g` string
  tunings. `studio/chord_shapes.py` already handles four-string ukulele shapes,
  and `studio/tab.py` writes configurable staff-line/tuning details; review the
  fixed fret limit and literal tuning model before extending.
- `studio/web/src/instruments.ts` fuzzy-searches model instrument IDs.
  `studio/web/src/audio.ts` uses SpessaSynth with a bundled SF3 and a fixed GM
  program map; `studio/web/src/renderAudio.ts` separately loads that SF3 for
  offline rendering. Extend these existing paths to select and load SF2
  presets, keeping custom names and GM fallbacks distinct.
- Add focused tests for local SoundFont persistence/reload and missing files,
  bank/program selection, live and offline preset routing, mixer independence,
  custom names in MusicXML, MIDI fallback mapping, ukulele tunings/fret bounds,
  and four-string tab/chord output.
11. Verify all edits persist.

## Phase 11 — Track import/export and project merging

Native MuScriptor track transfer is the preferred path for merging
independently transcribed recordings. Reuse canonical project notes/tracks,
`NoteStore`, autosave, playback and export; do not introduce a parallel music
model. Imported tracks must remain independent even when they use the same
instrument.

### Phase 11A — Native track export/import and direct project transfer

- Export selected tracks or selected notes to a versioned `.mustrack` JSON
  document based on canonical `ProjectNote`, `ProjectTrack`,
  `CustomInstrument`, and `SoundFontReference` structures.
- Preserve exact note timing, pitch, duration and velocity; track IDs/labels,
  instrument assignments, independent volume and ranges; custom instrument
  definitions and SoundFont references; and source tempo, meter, key and beat
  grid. Never include source audio or model weights.
- Import tracks directly from another saved Studio project, without a
  MusicXML/MIDI round trip. Allow track selection, destination name/instrument,
  target measure or playback cursor, original musical position, composition
  end, tempo-grid alignment or elapsed-time preservation, and semitone/octave
  transposition.
- Generate unique destination track/note IDs and unique playback aliases,
  preserve destination notes, preserve mixer independence, and apply the
  complete import as one undoable transaction.
- Expose `.mustrack` export from the standard Export panel as well as Track
  Transfer, with selected-track and selected-note subsets.
- Keep SoundFont references with the imported custom definitions. Do not copy
  SoundFont bytes into the native track file; if a referenced local file is
  unavailable, explain that the existing GM fallback will be used.
- Permit empty score-only projects with no audio/model. They must support
  editing, persistence, playback and score/MIDI/PDF export through the existing
  project pipeline.

Recommended implementation locations:

- `studio/web/src/editor/trackFile.ts`: versioned schema validation,
  serialization and import timing/transpose transformations.
- `studio/web/src/components/TrackTransferDialog.tsx` and `TopBar.tsx`: native
  file export, direct project selection, source-track/destination options.
- `studio/web/src/screens/ProjectScreen.tsx` and `hooks/useProject.ts`: one
  `NoteStore` patch and project metadata integration for undo/autosave.
- `studio/projects.py`, `studio/app.py`, `studio/web/src/api.ts`, and
  `screens/StartScreen.tsx`: score-only project lifecycle without audio.

Tests: native schema round-trip fidelity; selected-note/track export;
same-instrument track independence; direct project transfer; custom preset and
missing-SoundFont fallback; tempo/cursor/measure/end placement; elapsed-time
preservation; transposition bounds; unique IDs; one-step undo/redo; persistence;
and subsequent MIDI, MusicXML and PDF export.

### Phase 11B — MusicXML/MXL interoperability

- Retain external MusicXML (`.musicxml`, `.xml`) and compressed MusicXML
  (`.mxl`) import for MuseScore and other notation applications.
- Import selected source parts as independent tracks through the same
  canonical merge path. Permit repeated imports into one project and keep all
  destination notes.
- Create an audio-free score-only project directly from MusicXML/MXL. Import
  selected parts into an existing project at original position, a chosen
  measure, playback cursor or composition end. Align by destination musical
  beats or preserve source elapsed time; allow per-part name/program assignment
  and semitone transposition.
- Parse partwise and timewise scores, divisions/durations, chords/rests,
  voices, backup/forward, ties, pickup measures, meter/key/tempo changes,
  tuplet performed durations, part transposition and supported unpitched
  percussion. Preserve source maps for each import and warn about incompatible
  key/meter without overwriting destination settings.
- Embed versioned MuScriptor track/project metadata in the standard
  `identification/miscellaneous/miscellaneous-field` location. Bind it to a
  normalized score-content signature; restore exact native track/note/mixer
  data only when the score still matches, otherwise fall back to MusicXML.
  Other renderers may ignore the field, and external applications may strip it.
- Use safe XML parsing and bounded compressed-file handling. Do not require
  retranscription or AI inference. Evaluate music21 only if the existing
  parser cannot meet required semantics.
- Let users add or change project tempo and meter after import, even without an
  existing beat grid. Creating/changing the grid must not move note timestamps;
  explicitly setting tempo replaces a variable beat map with a fixed tempo.

Tests: part selection, repeated imports, current-project and score-only
round-trips, exact embedded metadata recovery and stale-metadata fallback,
tempo/meter/key changes, beat and elapsed alignment, ties, timewise scores,
percussion, unique IDs, undo/persistence and malformed/oversized XML/MXL
rejection.

## Phase 12 — Instrument validation and voice separation

- Keep Phase 5 range selection and octave-fold preview as the canonical
  implementation; expose range, polyphony and string-playability selections
  from both the instrument sidebar and piano-roll context menu.
- Store configurable maximum polyphony per stable track. Defaults include
  voice 1, ukulele 4, guitar 6 and bass 4; violin/cello values remain
  configurable. Use strict interval overlap (`start < other.end` and
  `other.start < end`), so notes touching at an endpoint are not simultaneous.
- Validate fretted instruments with the existing fretboard string/fret search,
  not pitch count alone. Never delete or octave-shift unplayable notes
  automatically; report all impossible combinations.
- Extend deterministic splitting with highest/lowest melodic extraction, N
  voices, automatic voice count, melody/harmony thresholding, maximum
  polyphony per destination and playable string-instrument partitioning. Use
  temporal overlap, pitch movement, rhythmic continuity and voice-crossing
  penalties; evaluate a bounded global assignment rather than onset-only chord
  grouping.
- Preview and audition proposed output tracks, allow destination instrument
  and name assignment, and optionally copy the original to a muted backup.
  Preserve every original note's pitch, onset, duration and velocity. Apply all
  note reassignment and track creation as one undoable transaction.
- Preserve guitar, bass and four-string ukulele tablature behavior. Do not
  modify the transcription engine/model.

Tests: two simultaneous monophonic melodies, crossing voices, sustained
overlaps, melody/harmony with different rhythms, five-note ukulele and
seven-note guitar chords, in-limit but physically impossible shapes, exact
boundary overlap, note conservation, same-instrument destination identities,
ambiguity reporting, undo/redo, save/reload and subsequent MIDI, MusicXML and
tablature/PDF exports.

## Deferred — Print-ready PDF export

Investigate and extend the existing MuseScore engraving/export pipeline. The
current `/studio/api/score/pdf` route already creates a ZIP from MuseScore PDF
output, including a full score and individual part PDFs; it builds MIDI from
the notes submitted by the editor, not from the original transcription. The
existing engraving path also preserves MusicXML notation such as tablature,
clefs, key signatures, ties and rests. Reuse this vector PDF pipeline rather
than rasterizing the browser or piano roll.

### Print options and outputs

- Export the current edited score as a paginated full orchestral score, an
  individual instrument part, or separate PDFs for each instrument. Retain a
  convenient all-files ZIP option alongside direct PDF downloads.
- Support US Letter and A4 paper, portrait and landscape, configurable margins
  and staff scaling.
- Keep MuseScore's automatic page/system layout. Allow optional manual page
  and system breaks at measure boundaries, represented in the generated score
  rather than applied to a rasterized preview.
- Include page numbers, title, composer and instrument/part names.
- Provide a paginated print preview when practical; it must reflect the same
  edited MusicXML and print settings as the exported PDF.
- Persist print settings per project, with backward-compatible defaults.

### Existing integration points and recommended work

- `studio/engrave.py`: `write_score` already converts MIDI to MusicXML and
  MuseScore MSCX, calls `set_page`, and renders `full_score.pdf` and part PDFs.
  `PAGE_SIZES` currently has only A4 and Letter, and `PAGE_MARGIN` is fixed.
  Extend page/style configuration and generated MusicXML/MSCX layout here.
- `studio/app.py`: `ScoreRequest.page` is currently limited to `a4` or
  `letter`; `/score/pdf` returns a ZIP. Extend the request with validated print
  settings and a route/response flow for individual PDFs, while continuing to
  call `score_midi(body)` so exports use current edited notes. `studio/models.py`
  manages transcription model lifecycle, not score-export request schemas.
- `studio/web/src/components/ExportPanel.tsx`: currently offers A4/Letter,
  calls `api.scorePdf(scoreBody())`, then lists PDFs from the returned ZIP.
  Add print controls, per-project settings, preview/download interactions and
  track/part selection here.
- `studio/web/src/components/ScoreView.tsx`: current preview uses
  OpenSheetMusicDisplay's SVG backend and measure hit boxes in a scrolling
  browser view; it is not a paginated print preview. Reuse only if its page
  layout can be made consistent with MuseScore output, otherwise keep preview
  as a follow-up and do not claim viewport rendering is print output.
- `studio/web/src/components/ScoreOptions.tsx` and `studio/web/src/export.ts`:
  likely locations for shared score options/request types and persisted print
  setting helpers. Store project-specific settings through the existing
  project document/autosave path rather than browser-only component state.

### Tests to add or extend

- `studio/tests/test_engrave.py`: paper-size dimensions, orientation, margins,
  staff scaling, generated manual page/system breaks at measure boundaries,
  metadata/page numbering and preservation of existing notation/layout.
- `studio/tests/test_score_routes.py`: validated settings, current-note MIDI
  input, full/part/per-instrument outputs, individual PDF and ZIP responses,
  and invalid page/layout choices.
- Frontend tests around `ExportPanel`/score settings: project save/reload
  defaults, preview/export option parity, and selection of full score versus
  instrument parts.
- Verify produced PDFs remain MuseScore-generated vector output and do not
  depend on a screenshot or browser viewport.

## Deferred — Desktop packaging

Desktop packaging remains outside the current editor development scope.

## Execution instructions

Complete one phase at a time. Inspect existing implementations before adding functionality. Add regression tests, run tests and report results after each phase. Record progress in `DEVELOPMENT_PROGRESS.md` so future agent sessions can resume without rereading the entire conversation.