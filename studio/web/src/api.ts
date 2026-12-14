import type { DiagramShape } from "./chordDiagram";
import { ProjectGoneError } from "./editor/autosave";
import { errorDetail } from "./export";
import { readEvents } from "./sse";
import type { BeatGrid, ChordSpan } from "./pianoroll";
import type { NativeTrackFile } from "./editor/trackFile";
import { loadSoundFont, saveSoundFontBytes } from "./soundfonts";

export type ModelSize = "large" | "medium" | "small";

export type ModelInfo = { size: ModelSize; available: boolean; active: boolean };

export type ModelsState = {
  models: ModelInfo[];
  active: ModelSize | null;
  busy: boolean;
  switching: boolean;
};

/**
 * A note in a project. `start` and `end` are streamed times, as /transcribe sent
 * them and /export expects them: the views subtract the grid's `onset_delay`.
 */
export type ProjectNote = {
  id: string;
  instrument: string;
  /** Stable track identity; absent only in legacy project files. */
  trackId?: string;
  pitch: number;
  start: number;
  end: number;
  velocity?: number;
};

/** A project track's identity, display label and independent mixer settings. */
export type ProjectTrack = {
  id: string;
  name: string;
  instrument: string;
  volume: number;
  /** Maximum number of notes that may overlap on this track; null means unlimited. */
  maxPolyphony?: number | null;
  /** Persisted mute state, used by generated backup tracks. */
  muted?: boolean;
  /** A manually assigned playback definition; never sent as a transcription hint. */
  customInstrumentId?: string;
  rangeLow?: number | null;
  rangeHigh?: number | null;
};

export type SoundFontReference = {
  id: string;
  name: string;
  /** Bank-MSB offset used to keep imported banks addressable beside the bundled bank. */
  bankOffset: number;
};

export type CustomInstrument = {
  id: string;
  name: string;
  soundfontId: string | null;
  bankMSB: number;
  bankLSB: number;
  program: number;
  gmFallbackProgram: number;
  clef: "treble";
  tuning: Tuning | null;
  alternativeTunings: Tuning[];
  fretCount: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
};

/** Legacy volume map, retained while older project documents are migrated. */
export type TrackVolume = Record<string, number>;

/** `partial`: stopped early, with the notes transcribed up to then. */
export type ProjectStatus = "created" | "transcribing" | "completed" | "partial";

export type ImportedMusicXmlNote = { pitch: number; start: number; end: number };
export type ImportedMusicXmlPart = {
  id: string;
  track_id?: string;
  name: string;
  program: number;
  drums: boolean;
  notes: ImportedMusicXmlNote[];
  end: number;
};
export type MusicXmlTimeSignature = {
  beat: number;
  beats: number;
  beat_type: number;
};
export type MusicXmlTempo = { beat: number; bpm: number };
export type MusicXmlImportResult = {
  parts: ImportedMusicXmlPart[];
  beats_per_bar: number;
  time_signature: { beats: number; beat_type: number } | null;
  time_signatures: MusicXmlTimeSignature[];
  key_signatures: Array<{ beat: number; fifths: number; mode: string; tonic: number | null }>;
  tempo_map: MusicXmlTempo[];
  measures: Array<{ number: string; index: number; start: number; end: number; implicit: boolean }>;
  key: ChosenKey | null;
  muscriptor_metadata: Record<string, unknown> | null;
};

export type ChosenKey = { tonic: number; mode: "major" | "minor" };

export type ProjectSummary = {
  id: string;
  name: string;
  status: ProjectStatus;
  model: ModelSize | null;
  note_count: number;
  updated: number;
  created: number;
  opened: number;
  /** Seconds of audio. Null when the file's length can't be read. */
  duration: number | null;
  audio_size: number;
  hints?: string[];
};

export type InstrumentSuggestion = { label: string; instruments: string[]; score: number };

export type ProjectDoc = {
  id: string;
  name: string;
  status: ProjectStatus;
  model: ModelSize | null;
  notes: ProjectNote[];
  tracks?: ProjectTrack[];
  /** Playback-only instruments; excluded from transcription hints. */
  customInstruments?: CustomInstrument[];
  /** Persistent local references. SoundFont bytes are stored in IndexedDB. */
  soundfonts?: SoundFontReference[];
  /** Legacy values keyed by instrument name; migrated into `tracks` on load. */
  trackVolumes?: TrackVolume;
  beat_grid: BeatGrid | null;
  /** Instruments to limit transcription to. Unset until a choice is made. */
  hints?: string[];
  /** The key set by hand. Unset or null follows detection. */
  key?: ChosenKey | null;
  /** Beats per bar set by hand. Unset or null follows detection. */
  meter?: number | null;
  /** Source MusicXML maps retained when the score contains changes over time. */
  tempo_map?: MusicXmlTempo[];
  time_signatures?: MusicXmlTimeSignature[];
  key_signatures?: Array<{ beat: number; fifths: number; mode: string; tonic: number | null }>;
  /** Source notation maps retained for each imported MusicXML part group. */
  musicxml_imports?: Array<{
    trackIds: string[];
    placement: "original" | "cursor" | "measure" | "end";
    alignment: "tempo" | "elapsed";
    transpose: number;
    tempo_map: MusicXmlTempo[];
    time_signatures: MusicXmlTimeSignature[];
    key_signatures: Array<{ beat: number; fifths: number; mode: string; tonic: number | null }>;
  }>;
  /** Seconds of audio, when its length could be read. */
  duration?: number | null;
  /** Tab and chord diagram choices for the score. Unset means none. */
  fretboard?: Fretboard | null;
  audio_name: string;
  audio_file?: string | null;
  created: number;
  updated: number;
  opened: number;
};

type ScanEvent =
  | { type: "progress"; completed: number; total: number }
  | { type: "heard"; suggestions: InstrumentSuggestion[] }
  | { type: "error"; message: string }
  | { type: "instruments"; instruments: { name: string; notes: number }[] };

async function json<T>(resp: Response): Promise<T> {
  if (!resp.ok) throw new Error(await errorDetail(resp));
  return resp.json();
}

const send = (doc: unknown, method: string): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(doc),
});

type KeyInfo = { tonic: number; mode: string; label: string; confidence: number; scale: number[] };

export type Analysis = {
  /** The key in use: the chosen one, or else the detected one. */
  key: KeyInfo | null;
  detected: KeyInfo | null;
  chords: ChordSpan[];
};

async function blob(resp: Response): Promise<Blob> {
  if (!resp.ok) throw new Error(await errorDetail(resp));
  return resp.blob();
}

/** Sheet music for the Score tab. Times are transport seconds. */
export type Tuning = "guitar" | "drop_d" | "bass" | "ukulele" | "ukulele_low_g";

export type StringPlayabilityTrack = {
  id: string;
  tuning: Tuning;
  capo: number;
  fret_count: number;
};

export type StringPlayabilityNote = {
  id: string;
  track_id: string;
  pitch: number;
  start: number;
  end: number;
};

export type StringPlayabilityResult = {
  unplayable_note_ids: string[];
  groups: string[][];
};

export type StringSeparationResult = StringPlayabilityResult & {
  ambiguous_note_ids: string[];
};

export type Fretboard = {
  tuning: Tuning;
  /** 0 to 7. Frets count from the capo; chord names stay at concert pitch. */
  capo: number;
  /** Number of playable frets on the configured instrument. */
  fret_count?: number;
  /** The track that gets a tab staff, or null for none. */
  tab: string | null;
  /** Chord diagrams above the chord names. */
  diagrams: boolean;
};

export const NO_FRETBOARD: Fretboard = {
  tuning: "guitar",
  capo: 0,
  fret_count: 15,
  tab: null,
  diagrams: false,
};

/** What fitting the tab changed: notes moved by octaves, chord notes left out. */
export type TabReport = { moved: number; dropped: number };

export type ScoreExport = { musicxml: string; sync: Record<string, unknown> };

export type ScoreView = {
  musicxml: string;
  /** Where each measure starts. */
  measures: number[];
  /** Where the last measure ends. */
  end: number;
  key: string | null;
  chords: number;
  /** Null when no tab was asked for, or its track isn't in the score. */
  tab: TabReport | null;
  /** One chord shape per chord symbol, in score order, when diagrams are on. */
  diagrams: DiagramShape[] | null;
};

/** How often to look at a model that is still loading. */
const LOAD_POLL_MS = 500;

export const api = {
  models: () => fetch("/studio/api/models").then(json<ModelsState>),

  chooseModel: (size: ModelSize) =>
    fetch("/studio/api/model", send({ size }, "POST")).then(json<{ active: ModelSize }>),

  createProject(file: File, model: ModelSize, name: string) {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("model", model);
    form.append("name", name);
    return fetch("/studio/api/projects", { method: "POST", body: form }).then(json<ProjectDoc>);
  },

  createTrackProject(trackFile: NativeTrackFile, name: string) {
    return fetch(
      "/studio/api/projects/from-mustrack",
      send({ track_file: trackFile, name }, "POST"),
    ).then(json<ProjectDoc>);
  },

  importProjectArchive(file: File) {
    const form = new FormData();
    form.append("file", file, file.name);
    return fetch("/studio/api/projects/import", { method: "POST", body: form }).then(json<ProjectDoc>);
  },

  createScoreOnlyProject: (name: string) =>
    fetch("/studio/api/projects/score-only", send({ name }, "POST")).then(json<ProjectDoc>),

  createMusicXmlProject(file: File, name: string) {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("name", name);
    return fetch("/studio/api/projects/from-musicxml", { method: "POST", body: form }).then(json<ProjectDoc>);
  },

  importMusicXml(file: File) {
    const form = new FormData();
    form.append("file", file, file.name);
    return fetch("/studio/api/import/musicxml", { method: "POST", body: form }).then(
      json<MusicXmlImportResult>,
    );
  },

  getProject: (id: string) => fetch(`/studio/api/projects/${id}`).then(json<ProjectDoc>),

  saveProject: async (doc: ProjectDoc) => {
    const resp = await fetch(`/studio/api/projects/${doc.id}`, send(doc, "PUT"));
    if (resp.status === 404) throw new ProjectGoneError();
    return json<ProjectDoc>(resp);
  },

  async deleteProject(id: string) {
    const resp = await fetch(`/studio/api/projects/${id}`, { method: "DELETE" });
    // Already gone, perhaps from another tab: what was asked for has happened.
    if (!resp.ok && resp.status !== 404) throw new Error(await errorDetail(resp));
  },

  beatGrid: (id: string, onsets: number[]) =>
    fetch(`/studio/api/projects/${id}/beat-grid`, send({ onsets }, "POST"))
      .then(json<{ beat_grid: BeatGrid | null }>)
      .then((r) => r.beat_grid),

  projects: () => fetch("/studio/api/projects").then(json<ProjectSummary[]>),

  copyProject: (id: string) =>
    fetch(`/studio/api/projects/${id}/copy`, { method: "POST" }).then(json<ProjectDoc>),

  async exportProject(doc: ProjectDoc) {
    const form = new FormData();
    for (const font of doc.soundfonts ?? []) {
      const suffix = font.name.toLowerCase().endsWith(".sf3") ? ".sf3" : ".sf2";
      try {
        const file = new File([await loadSoundFont(font.id)], `${font.id}${suffix}`);
        form.append("soundfonts", file, file.name);
      } catch {
        // An imported project may already have the SoundFont bytes on the server.
      }
    }
    return fetch(`/studio/api/projects/${doc.id}/export`, { method: "POST", body: form }).then(blob);
  },

  async restoreProjectSoundFonts(doc: ProjectDoc) {
    await Promise.all((doc.soundfonts ?? []).map(async (font) => {
      const response = await fetch(`/studio/api/projects/${doc.id}/soundfonts/${font.id}`);
      if (response.status === 404) return;
      if (!response.ok) throw new Error(await errorDetail(response));
      await saveSoundFontBytes(font.id, font.name, await response.arrayBuffer());
    }));
  },

  /** Note that a project was opened, for the Library's order. */
  markOpened: (id: string) => fetch(`/studio/api/projects/${id}/opened`, { method: "POST" }),

  analysis: (notes: ProjectNote[], beat_grid: BeatGrid | null, key: ChosenKey | null) =>
    fetch("/studio/api/analysis", send({ notes, beat_grid, key }, "POST")).then(json<Analysis>),
  stringPlayability: (tracks: StringPlayabilityTrack[], notes: StringPlayabilityNote[]) =>
    fetch("/studio/api/analysis/string-playability", send({ tracks, notes }, "POST"))
      .then(json<StringPlayabilityResult>),
  separateStrings: (
    tuning: Tuning,
    capo: number,
    fret_count: number,
    max_polyphony: number | null,
    notes: StringPlayabilityNote[],
  ) => fetch(
    "/studio/api/analysis/separate-strings",
    send({ tuning, capo, fret_count, max_polyphony, notes }, "POST"),
  ).then(json<StringSeparationResult>),

  scoreView: (body: unknown) =>
    fetch("/studio/api/score/view", send(body, "POST")).then(json<ScoreView>),
  /** One engraving's MusicXML and its sync data, so the two always match. */
  scoreSync: (body: unknown) =>
    fetch("/studio/api/score/sync", send(body, "POST")).then(json<ScoreExport>),

  scorePdf: (body: unknown) => fetch("/studio/api/score/pdf", send(body, "POST")).then(blob),

  /** Part of the project's audio, as a file to transcribe. */
  async audioRange(id: string, range: { start: number; end: number }): Promise<File> {
    const query = `start=${range.start}&end=${range.end}`;
    const data = await fetch(`/studio/api/projects/${id}/audio-range?${query}`).then(blob);
    return new File([data], "range.wav", { type: "audio/wav" });
  },

  /**
   * Load the model `doc` was set up for, if another one is in memory. A load
   * already under way, such as the one Continue starts, is waited for, because
   * the server refuses a second one.
   */
  async ensureModel(doc: ProjectDoc, onLoading?: () => void, signal?: AbortSignal) {
    if (!doc.model) return;
    let state = await api.models();
    if (state.active === doc.model) return;
    onLoading?.();
    while (state.switching) {
      await new Promise((done) => setTimeout(done, LOAD_POLL_MS));
      signal?.throwIfAborted();
      state = await api.models();
    }
    if (state.active !== doc.model) await api.chooseModel(doc.model);
  },

  /** Suggested instrument names, most notes first. */
  async detectInstruments(
    doc: ProjectDoc,
    signal: AbortSignal,
    on: {
      onProgress: (done: number, total: number) => void;
      onLoading: () => void;
      onHeard: (suggestions: InstrumentSuggestion[]) => void;
    },
  ): Promise<string[]> {
    await api.ensureModel(doc, on.onLoading, signal);
    const resp = await fetch(`/studio/api/projects/${doc.id}/detect-instruments`, {
      method: "POST",
      signal,
    });
    if (!resp.ok || !resp.body) throw new Error(await errorDetail(resp));
    for await (const raw of readEvents(resp.body)) {
      const event = raw as ScanEvent;
      if (event.type === "progress") on.onProgress(event.completed, event.total);
      else if (event.type === "heard") on.onHeard(event.suggestions);
      else if (event.type === "error") throw new Error(event.message);
      else return event.instruments.map((i) => i.name);
    }
    throw new Error("the analysis ended early");
  },

  /** The original recording as MP3. */
  audioMp3: (id: string) => fetch(`/studio/api/projects/${id}/audio.mp3`).then(blob),

  /** A WAV, such as the synth render, as MP3. */
  async wavToMp3(wav: Blob): Promise<Blob> {
    return fetch("/studio/api/audio/mp3", { method: "POST", body: wav }).then(blob);
  },

  async audioFile(doc: ProjectDoc): Promise<File> {
    if (!doc.audio_file) throw new Error("This score-only project has no source audio.");
    const resp = await fetch(`/studio/api/projects/${doc.id}/audio`);
    if (!resp.ok) throw new Error(await errorDetail(resp));
    const blob = await resp.blob();
    return new File([blob], doc.audio_name, { type: blob.type });
  },
};
