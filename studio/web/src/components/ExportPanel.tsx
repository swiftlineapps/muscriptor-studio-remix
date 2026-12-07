import { unzipSync } from "fflate";
import { Download, FileMusic, FileText, LoaderCircle, Music4 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  api,
  type ChosenKey,
  type CustomInstrument,
  type ProjectDoc,
  type ProjectNote,
  type ScoreExport,
} from "../api";
import { exportMidi, saveBlob, type NoteCleanup, type TimingOverrides } from "../export";
import { displayName } from "../instruments";
import { createTrackFile } from "../editor/trackFile";
import { renderAudio, type OfflineCustomPreset } from "../renderAudio";
import { engravingKey, fretboardRequest } from "../score";
import { METERS } from "../pianoroll";
import { Button, Checkbox, Segmented, Select, SidePanel } from "./ui";

const GRIDS = [
  { value: 0, label: "Automatic" },
  { value: 1, label: "1/4 notes" },
  { value: 2, label: "1/8 notes" },
  { value: 3, label: "1/8 triplets" },
  { value: 4, label: "1/16 notes" },
  { value: 6, label: "1/16 triplets" },
  { value: 8, label: "1/32 notes" },
];


type SheetFile = { name: string; bytes: Uint8Array<ArrayBuffer> };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-4 pb-5">
      <h3 className="mb-3 text-sm font-semibold text-content">{title}</h3>
      <div className="flex flex-col gap-3.5">{children}</div>
    </section>
  );
}

function FormatButton(props: {
  title: string;
  extension: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const { title, extension, busy, disabled, onClick } = props;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex h-14 flex-1 flex-col items-center justify-center rounded-control border border-line-strong text-content transition-colors enabled:hover:bg-raised disabled:opacity-45"
    >
      {busy ? (
        <LoaderCircle size={16} className="animate-spin text-muted" />
      ) : (
        <>
          <span className="text-[13px] font-semibold">{title}</span>
          <span className="max-w-full truncate px-2 text-xs text-muted">{extension}</span>
        </>
      )}
    </button>
  );
}

/** A PDF's name: file names also carry MuseScore's own name for the instrument. */
function fileLabel(file: string, instruments: string[], labels: Record<string, string>): string {
  if (file === "full_score.pdf") return "Full score";
  const stem = file.replace(/^\d+_/, "").replace(/\.pdf$/, "");
  const tab = stem.endsWith("_tab");
  const part = tab ? stem.slice(0, -4) : stem;
  const known = instruments.find((name) => part.endsWith(name.replace("#", "_")));
  const text = known ? labels[known] ?? displayName(known) : part.replace(/_/g, " ");
  return tab ? `${text} tablature` : text;
}

export function ExportPanel(props: {
  doc: ProjectDoc;
  notes: ProjectNote[];
  names: string[];
  selectedNoteIds: ReadonlySet<string>;
  trackVolumes: Record<string, number>;
  chosenKey: ChosenKey | null;
  hasChords: boolean;
  /** Shared with the roll, so bars match everywhere. */
  meter: number;
  onMeter: (meter: number) => void;
  onClose: () => void;
}) {
  const { doc, notes, names, selectedNoteIds, trackVolumes, chosenKey, hasChords, meter, onMeter, onClose } = props;
  const grid = doc.beat_grid;
  const followable = (grid?.beats?.length ?? 0) >= 2;
  const [tempoMap, setTempoMap] = useState(followable && grid?.steady === false);
  const [quantize, setQuantize] = useState(false);
  const [beatScale, setBeatScale] = useState(1);
  const [rhythm, setRhythm] = useState(0);
  const [chords, setChords] = useState(true);
  const [page, setPage] = useState<"a4" | "letter">("a4");
  const [midiStart, setMidiStart] = useState<"audio" | "bar">("audio");
  const [included, setIncluded] = useState<Set<string>>(() => new Set(names));
  const [trackFileTracks, setTrackFileTracks] = useState<Set<string>>(
    () => new Set((doc.tracks ?? []).map((track) => track.id)),
  );
  const [trackFileSelectedNotes, setTrackFileSelectedNotes] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheets, setSheets] = useState<SheetFile[] | null>(null);
  const [tabWarning, setTabWarning] = useState<string | null>(null);
  const archive = useRef<Blob | null>(null);
  const engraved = useRef<{ key: string; result: Promise<ScoreExport> } | null>(null);
  const ready = useRef<HTMLParagraphElement>(null);

  const selected = useMemo(
    () => notes.filter((n) => included.has(n.instrument)).map((n) => {
      const track = doc.tracks?.find((candidate) => candidate.id === n.trackId)
        ?? doc.tracks?.find((candidate) => candidate.instrument === n.instrument);
      const custom = doc.customInstruments?.find(
        (instrument) => instrument.id === track?.customInstrumentId,
      );
      return {
        ...n,
        volume: trackVolumes[n.instrument] ?? doc.trackVolumes?.[n.instrument] ?? 127,
        track_name: track?.name ?? custom?.name ?? displayName(n.instrument),
        ...(custom ? { midi_program: custom.gmFallbackProgram } : {}),
      };
    }),
    [notes, included, trackVolumes, doc.trackVolumes, doc.tracks, doc.customInstruments],
  );
  const musicXmlTrackFile = useMemo(() => {
    const trackIds = new Set<string>();
    const nativeNotes = selected.map((note) => {
      const track = doc.tracks?.find((candidate) => candidate.id === note.trackId)
        ?? doc.tracks?.find((candidate) => candidate.instrument === note.instrument);
      const trackId = note.trackId ?? track?.id;
      if (trackId) trackIds.add(trackId);
      return { ...note, ...(trackId ? { trackId } : {}) };
    });
    return createTrackFile({ ...doc, notes: nativeNotes }, trackIds);
  }, [selected, doc]);
  const trackNames = useMemo(
    () => Object.fromEntries((doc.tracks ?? []).map((track) => [track.instrument, track.name])),
    [doc.tracks],
  );
  const offlinePresets = useMemo<OfflineCustomPreset[]>(() => {
    const used = new Set(selected.map((note) => note.instrument));
    return (doc.tracks ?? []).flatMap((track) => {
      if (!used.has(track.instrument)) return [];
      const custom: CustomInstrument | undefined = doc.customInstruments?.find(
        (instrument) => instrument.id === track.customInstrumentId,
      );
      if (!custom) return [];
      const soundfont = doc.soundfonts?.find((font) => font.id === custom.soundfontId);
      return [{
        trackName: custom.name,
        soundfontId: custom.soundfontId,
        bankMSB: custom.bankMSB,
        bankLSB: custom.bankLSB,
        program: custom.program,
        bankOffset: soundfont?.bankOffset ?? 0,
      }];
    });
  }, [selected, doc.tracks, doc.customInstruments, doc.soundfonts]);

  const timing: TimingOverrides = {
    bpm: null,
    beats_per_bar: meter === grid?.beats_per_bar ? null : meter,
    first_downbeat: null,
    tempo_map: tempoMap,
    beat_scale: beatScale,
  };
  const cleanup: NoteCleanup = {
    quantize: quantize && grid !== null,
    subdivision: rhythm || null,
    strength: 1,
    fill_gaps: quantize ? 0.25 : 0,
    trim_leading_bars: midiStart === "bar",
  };
  const stem = doc.name;
  const mp3Name = (doc.audio_name || stem).replace(/[.][a-zA-Z0-9]+$/, "") + ".mp3";

  async function run(task: string, work: () => Promise<void>) {
    setBusy(task);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const midi = () => exportMidi(selected, grid, timing, cleanup);

  const scoreBody = () => ({
    notes: selected.map(({ instrument, pitch, start, end, volume, velocity, track_name, midi_program, trackId }) => ({
      instrument,
      pitch,
      start,
      end,
      volume,
      velocity,
      track_name,
      track_id: trackId ?? doc.tracks?.find((track) => track.instrument === instrument)?.id,
      midi_program,
    })),
    beat_grid: grid && { ...grid, onset_delay: grid.onset_delay ?? 0, steady: grid.steady ?? true, beats: grid.beats ?? null },
    options: { ...timing, ...cleanup, fill_gaps: 0.25 },
    key: chosenKey,
    chords,
    page,
    fretboard: fretboardRequest(doc.fretboard),
    track_names: trackNames,
    muscriptor_metadata: musicXmlTrackFile,
    sync: { score_filename: `${stem}.musicxml`, audio_filename: mp3Name, audio_duration: doc.duration ?? null },
  });

  // MusicXML and Sync data share one engraving, because a second one can differ
  // (MuseScore writes the date in) and the sync data holds the MusicXML's hash.
  const scoreExport = () => {
    const body = scoreBody();
    const key = engravingKey(body);
    if (engraved.current?.key !== key) {
      const result = api.scoreSync(body);
      engraved.current = { key, result };
      // A failure isn't kept: the next press tries again.
      result.catch(() => {
        if (engraved.current?.result === result) engraved.current = null;
      });
    }
    return engraved.current!.result;
  };

  // Prepared PDFs show the options they were made with, so they end with them.
  useEffect(() => {
    setSheets(null);
    setTabWarning(null);
    archive.current = null;
  }, [tempoMap, beatScale, meter, rhythm, chords, page, included, doc.fretboard]);

  // The list opens below the fold, so bring it into view.
  useEffect(() => {
    if (sheets) ready.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [sheets]);

  const noneOn = selected.length === 0;
  const anyBusy = busy !== null;

  return (
    <SidePanel
      title="Export"
      subtitle="Download editable files, sheet music or a synth render."
      onClose={onClose}
    >
      {grid ? (
        <Section title="Timing">
          {followable && (
            <div>
              <p className="mb-1 text-[13px] font-medium text-content">Bar lines</p>
              <Segmented
                label="Bar lines"
                value={tempoMap ? "performance" : "fixed"}
                options={[
                  { value: "performance", label: "Follow the performance" },
                  { value: "fixed", label: "One fixed tempo" },
                ]}
                onChange={(v) => setTempoMap(v === "performance")}
              />
            </div>
          )}
          <Checkbox
            label="Quantize"
            hint="Moves notes onto the beat grid. This changes what you hear. Sheet music is always quantized."
            checked={quantize}
            onChange={setQuantize}
          />
          <div>
            <p className="mb-1 text-[13px] font-medium text-content">Beat reading</p>
            <Segmented
              label="Beat reading"
              value={beatScale}
              options={[
                { value: 0.5, label: "Half time" },
                { value: 1, label: "As detected" },
                { value: 2, label: "Double time" },
              ]}
              onChange={setBeatScale}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Meter"
              value={meter}
              options={METERS.map((n) => ({
                value: n,
                label: n === grid.beats_per_bar ? `${n}/4 (detected)` : `${n}/4`,
              }))}
              onChange={onMeter}
            />
            <Select label="Rhythm grid" value={rhythm} options={GRIDS} onChange={setRhythm} />
          </div>
        </Section>
      ) : (
        <p className="mb-4 text-[13px] text-muted">
          No beat grid was found, so bar lines, quantizing and meter aren't available.
        </p>
      )}

      <Section title="What to include">
        <div className="grid grid-cols-2 gap-2">
          {names.map((name) => (
            <Checkbox
              key={name}
              label={trackNames[name] ?? displayName(name)}
              checked={included.has(name)}
              onChange={(on) => {
                const next = new Set(included);
                if (on) next.add(name);
                else next.delete(name);
                setIncluded(next);
              }}
            />
          ))}
        </div>
        <Checkbox
          label="Chord symbols"
          hint={
            grid
              ? hasChords
                ? "Adds detected chords to MusicXML and sheet music."
                : "No chords were detected in this song, so the score may show none."
              : "Needs a beat grid, to place chords on bars."
          }
          checked={chords && grid !== null}
          disabled={!grid}
          onChange={setChords}
        />
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-[13px] font-medium text-content">MIDI starts at</p>
            <p className="text-xs text-muted">
              {midiStart === "audio"
                ? "Keeps any empty bars before the first note."
                : "Drops the empty bars before the first note."}
            </p>
          </div>
          <Segmented
            label="MIDI starts at"
            value={midiStart}
            options={[
              { value: "audio", label: "Song start" },
              { value: "bar", label: "First note's bar" },
            ]}
            onChange={setMidiStart}
          />
        </div>
      </Section>

      <Section title="Download">
        <div className="rounded-control border border-line p-3">
          <p className="text-[13px] font-medium text-content">MuScriptor tracks</p>
          <p className="mb-2 text-xs text-muted">
            Portable native tracks with timing, mixer and custom-instrument metadata.
          </p>
          <div className="max-h-32 space-y-1 overflow-y-auto">
            {(doc.tracks ?? []).map((track) => (
              <Checkbox
                key={track.id}
                label={track.name}
                checked={trackFileTracks.has(track.id)}
                onChange={(on) => {
                  const next = new Set(trackFileTracks);
                  if (on) next.add(track.id);
                  else next.delete(track.id);
                  setTrackFileTracks(next);
                }}
              />
            ))}
          </div>
          <Checkbox
            label={`Only selected notes (${selectedNoteIds.size})`}
            hint="Otherwise, all notes from the checked tracks are exported."
            checked={trackFileSelectedNotes}
            disabled={!selectedNoteIds.size}
            onChange={setTrackFileSelectedNotes}
          />
          <Button
            className="mt-2 w-full"
            disabled={anyBusy || !trackFileTracks.size || (trackFileSelectedNotes && !selectedNoteIds.size)}
            onClick={() =>
              run("mustrack", async () => {
                const portable = createTrackFile(
                  { ...doc, notes },
                  trackFileTracks,
                  trackFileSelectedNotes ? new Set(selectedNoteIds) : undefined,
                );
                const filename = `${stem.replace(/[<>:"/\\|?*]/g, "_") || "project"}.mustrack`;
                saveBlob(
                  new Blob([JSON.stringify(portable, null, 2)], { type: "application/json" }),
                  filename,
                );
              })
            }
          >
            {busy === "mustrack" ? <LoaderCircle size={14} className="animate-spin" /> : <Download size={14} />}
            Download .mustrack
          </Button>
        </div>
        <div className="flex gap-2">
          <FormatButton
            title="MIDI"
            extension=".mid"
            busy={busy === "midi"}
            disabled={anyBusy || noneOn}
            onClick={() => run("midi", async () => saveBlob(await midi(), `${stem}.mid`))}
          />
          <FormatButton
            title="MusicXML"
            extension=".musicxml"
            busy={busy === "xml"}
            disabled={anyBusy || noneOn}
            onClick={() =>
              run("xml", async () =>
                saveBlob(
                  new Blob([(await scoreExport()).musicxml], { type: "application/vnd.recordare.musicxml+xml" }),
                  `${stem}.musicxml`,
                ),
              )
            }
          />
          <FormatButton
            title="Sync data"
            extension=".sync.json"
            busy={busy === "sync"}
            disabled={anyBusy || noneOn}
            onClick={() =>
              run("sync", async () =>
                saveBlob(
                  new Blob([JSON.stringify((await scoreExport()).sync, null, 2)], { type: "application/json" }),
                  `${stem}.sync.json`,
                ),
              )
            }
          />
        </div>
        <div className="flex gap-2">
          {doc.audio_file && (
            <FormatButton
              title="Original audio"
              extension=".mp3"
              busy={busy === "original"}
              disabled={anyBusy}
              onClick={() =>
                run("original", async () => {
                  saveBlob(await api.audioMp3(doc.id), mp3Name);
                })
              }
            />
          )}
          <FormatButton
            title="Synth render"
            extension=".mp3"
            busy={busy === "wav"}
            disabled={anyBusy || noneOn}
            onClick={() => run("wav", async () => saveBlob(await api.wavToMp3(await renderAudio(await midi(), offlinePresets)), `${stem} (synth render).mp3`))}
          />
        </div>
        <p className="-mt-1 text-xs text-muted">
          {doc.audio_file && "Original audio is your recording, for use with MusicXML and Sync data. "}
          Synth render is the notes played back by a synthesizer.
        </p>

        <div className="rounded-control border border-line p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-content">
                <FileText size={14} className="text-muted" />
                Sheet music
              </p>
              <p className="text-xs text-muted">
                {doc.fretboard?.tab
                  ? `Full score, each instrument, and ${(trackNames[doc.fretboard.tab] ?? displayName(doc.fretboard.tab)).toLowerCase()} tablature.`
                  : "Full score and each instrument. Choose a track for tablature in the Score tab."}
              </p>
            </div>
            <Select
              label="Page size"
              hideLabel
              className="w-24"
              value={page}
              options={[
                { value: "a4", label: "A4" },
                { value: "letter", label: "Letter" },
              ]}
              onChange={(v) => {
                setPage(v);
                setSheets(null);
              }}
            />
          </div>
          <Button
            className="mt-3 w-full"
            disabled={anyBusy || noneOn}
            onClick={() =>
              run("pdf", async () => {
                const zip = await api.scorePdf(scoreBody());
                archive.current = zip;
                const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
                const warning = files["tablature-warning.txt"];
                setTabWarning(warning ? new TextDecoder().decode(warning) : null);
                setSheets(
                  Object.entries(files)
                    .filter(([name]) => name.endsWith(".pdf"))
                    .map(([name, bytes]) => ({ name, bytes: bytes as Uint8Array<ArrayBuffer> }))
                    .sort((a, b) => a.name.localeCompare(b.name)),
                );
              })
            }
          >
            {busy === "pdf" ? (
              <>
                <LoaderCircle size={14} className="animate-spin" />
                Preparing. Long songs take a minute.
              </>
            ) : (
              <>
                <Music4 size={14} />
                Prepare PDFs
              </>
            )}
          </Button>

          {sheets && (
            <p ref={ready} className="mt-3 text-[13px] font-medium text-ok">
              Your PDFs are ready. Choose one to download.
            </p>
          )}
          {tabWarning && (
            <p role="status" className="mt-2 text-[13px] text-warn">
              Tablature warning: {tabWarning}
            </p>
          )}
          {sheets && (
            <ul className="mt-2 flex flex-col">
              {sheets.map((file) => (
                <li key={file.name}>
                  <button
                    type="button"
                    onClick={() =>
                      saveBlob(new Blob([file.bytes], { type: "application/pdf" }), `${stem} - ${file.name}`)
                    }
                    className="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-[13px] text-content hover:bg-raised"
                  >
                    <FileMusic size={14} className="shrink-0 text-muted" />
                    <span className="min-w-0 flex-1 truncate">{fileLabel(file.name, names, trackNames)}</span>
                    <Download size={14} className="shrink-0 text-muted" />
                  </button>
                </li>
              ))}
              <li>
                <Button
                  variant="quiet"
                  className="mt-1 w-full"
                  onClick={() => archive.current && saveBlob(archive.current, `${stem} sheet music.zip`)}
                >
                  <Download size={14} />
                  Download all
                </Button>
              </li>
            </ul>
          )}
        </div>

        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
      </Section>
    </SidePanel>
  );
}
