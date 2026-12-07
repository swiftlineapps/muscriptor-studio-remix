import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectDoc, ProjectSummary, ProjectTrack } from "../api";
import { api } from "../api";
import { INSTRUMENT_ORDER } from "../audio";
import { normalizeProject } from "../editor/tracks";
import {
  createTrackFile,
  parseTrackFile,
  prepareTrackImport,
  type NativeTrackFile,
} from "../editor/trackFile";
import { Button, Checkbox, Modal, Select } from "./ui";

type PreparedImport = ReturnType<typeof prepareTrackImport>;
type TrackEdit = { name: string; instrument: string };

function download(doc: ProjectDoc, file: NativeTrackFile) {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${doc.name.replace(/[<>:"/\\|?*]/g, "_") || "tracks"}.mustrack`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function validInstrument(value: string) {
  return INSTRUMENT_ORDER.includes(value) || /^program_(?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-7])$/.test(value);
}

export function TrackTransferDialog(props: {
  projectId: string;
  doc: ProjectDoc;
  selectedNoteIds: ReadonlySet<string>;
  cursorSeconds: number;
  destinationEndSeconds: number;
  onClose: () => void;
  onImport: (data: PreparedImport) => void;
}) {
  const { projectId, doc, selectedNoteIds, cursorSeconds, destinationEndSeconds, onClose, onImport } = props;
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [sourceProjectId, setSourceProjectId] = useState("");
  const [file, setFile] = useState<NativeTrackFile | null>(null);
  const [selectedTracks, setSelectedTracks] = useState<Set<string>>(new Set());
  const [edits, setEdits] = useState<Record<string, TrackEdit>>({});
  const [selectedExportTracks, setSelectedExportTracks] = useState<Set<string>>(
    () => new Set((doc.tracks ?? []).map((track) => track.id)),
  );
  const [selectedNotesOnly, setSelectedNotesOnly] = useState(selectedNoteIds.size > 0);
  const [placement, setPlacement] = useState<"original" | "cursor" | "measure" | "end">("end");
  const [alignment, setAlignment] = useState<"tempo" | "elapsed">("tempo");
  const [measure, setMeasure] = useState(1);
  const [transpose, setTranspose] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const availableTracks = useMemo(() => file?.tracks ?? [], [file]);
  const sourceProjects = useMemo(() => projects.filter((item) => item.id !== projectId), [projects, projectId]);

  useEffect(() => {
    api.projects().then(setProjects, (reason) => {
      setProjectError(reason instanceof Error ? reason.message : String(reason));
    });
  }, []);

  function useFile(parsed: NativeTrackFile) {
    setFile(parsed);
    setSelectedTracks(new Set(parsed.tracks.map((track) => track.id)));
    setEdits(Object.fromEntries(parsed.tracks.map((track) => [
      track.id,
      { name: track.name, instrument: track.instrument.split("#", 1)[0] },
    ])));
  }

  async function loadNativeFile(input: File | undefined) {
    if (!input) return;
    setError(null);
    if (input.size > 32 * 1024 * 1024) {
      setError("Track files must be 32 MB or smaller.");
      return;
    }
    try {
      useFile(parseTrackFile(JSON.parse(await input.text())));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function loadProject() {
    if (!sourceProjectId) return;
    setBusy(true);
    setError(null);
    try {
      const source = normalizeProject(await api.getProject(sourceProjectId));
      const bundle = createTrackFile(source, new Set((source.tracks ?? []).map((track) => track.id)));
      useFile(bundle);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  function exportTracks() {
    const ids = selectedExportTracks;
    if (!ids.size) return;
    download(
      doc,
      createTrackFile(
        doc,
        ids,
        selectedNotesOnly ? new Set(selectedNoteIds) : undefined,
      ),
    );
  }

  function importTracks() {
    if (!file) return;
    const included = file.tracks.filter((track) => selectedTracks.has(track.id));
    if (!included.length) return;
    for (const track of included) {
      const instrument = edits[track.id]?.instrument.trim() || track.instrument.split("#", 1)[0];
      if (!validInstrument(instrument)) {
        setError(`"${instrument}" is not a supported instrument ID or General MIDI program.`);
        return;
      }
    }
    const ids = new Set(included.map((track) => track.id));
    const subset: NativeTrackFile = {
      ...file,
      tracks: included,
      notes: file.notes.filter((note) => ids.has(note.trackId ?? note.instrument)),
      customInstruments: file.customInstruments.filter((instrument) =>
        included.some((track) => track.customInstrumentId === instrument.id),
      ),
    };
    try {
      const prepared = prepareTrackImport(
        subset,
        {
          placement,
          alignment,
          measure,
          cursorSeconds,
          transpose,
          destinationGrid: doc.beat_grid,
          destinationMeter: doc.meter ?? null,
          destinationEndSeconds,
          existingCustomInstruments: doc.customInstruments ?? [],
          existingSoundfonts: doc.soundfonts ?? [],
        },
        doc.tracks ?? [],
      );
      const editsById = new Map(included.map((track) => [track.id, edits[track.id]]));
      const tracks: ProjectTrack[] = prepared.tracks.map((track, index) => {
        const edit = editsById.get(included[index].id);
        const source = included[index];
        const destinationInstrument = edit?.instrument.trim() || source.instrument.split("#", 1)[0];
        const changedInstrument = destinationInstrument !== source.instrument.split("#", 1)[0];
        const uniqueSuffix = track.instrument.slice(track.instrument.lastIndexOf("#import-"));
        return {
          ...track,
          name: edit?.name.trim() || track.name,
          instrument: changedInstrument ? `${destinationInstrument}${uniqueSuffix}` : track.instrument,
          customInstrumentId: changedInstrument ? undefined : track.customInstrumentId,
        };
      });
      const trackById = new Map(tracks.map((track) => [track.id, track]));
      const notes = prepared.notes.map((note) => ({
        ...note,
        instrument: trackById.get(note.trackId ?? "")?.instrument ?? note.instrument,
      }));
      onImport({ ...prepared, tracks, notes });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  const missingSoundfont = file?.soundfonts.some(
    (soundfont) => !doc.soundfonts?.some(
      (item) => item.id === soundfont.id && item.name === soundfont.name,
    ),
  );

  return (
    <Modal title="Track transfer" subtitle="Export native tracks or merge tracks from a file or another Studio project." onClose={onClose}>
      <div className="max-h-[70vh] space-y-5 overflow-y-auto pr-1">
        <section className="space-y-3">
          <h3 className="text-[13px] font-semibold text-content">Export selected tracks or notes</h3>
          <div className="max-h-32 space-y-2 overflow-y-auto rounded-control border border-line p-2">
            {(doc.tracks ?? []).map((track) => (
              <Checkbox
                key={track.id}
                label={track.name}
                checked={selectedExportTracks.has(track.id)}
                onChange={(on) => {
                  const next = new Set(selectedExportTracks);
                  if (on) next.add(track.id);
                  else next.delete(track.id);
                  setSelectedExportTracks(next);
                }}
              />
            ))}
            {!doc.tracks?.length && <p className="text-xs text-muted">No tracks to export yet.</p>}
          </div>
          <Checkbox
            label={`Only currently selected notes (${selectedNoteIds.size})`}
            hint="When off, all notes on the checked tracks are included."
            checked={selectedNotesOnly}
            disabled={selectedNoteIds.size === 0}
            onChange={setSelectedNotesOnly}
          />
          <Button disabled={!selectedExportTracks.size} onClick={exportTracks}>Download .mustrack</Button>
        </section>

        <section className="space-y-3 border-t border-line pt-4">
          <h3 className="text-[13px] font-semibold text-content">Import tracks</h3>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => fileInput.current?.click()}>Choose .mustrack file</Button>
            <input
              ref={fileInput}
              type="file"
              accept=".mustrack,application/json"
              hidden
              onChange={(event) => void loadNativeFile(event.target.files?.[0])}
            />
            <Select
              label="Studio project"
              value={sourceProjectId}
              options={[
                { value: "", label: "Choose an existing project…" },
                ...sourceProjects.map((item) => ({ value: item.id, label: item.name })),
              ]}
              onChange={setSourceProjectId}
            />
            <Button disabled={!sourceProjectId || busy} onClick={() => void loadProject()}>
              {busy ? "Loading…" : "Load tracks"}
            </Button>
          </div>
          {projectError && <p role="status" className="text-xs text-muted">Project list unavailable: {projectError}</p>}
          {file && (
            <>
              <p className="text-xs text-muted">
                {file.tracks.length} source tracks · {file.notes.length.toLocaleString()} notes
              </p>
              <div className="max-h-44 space-y-3 overflow-y-auto rounded-control border border-line p-2">
                {availableTracks.map((track) => (
                  <div key={track.id} className="space-y-1.5 border-b border-line pb-2 last:border-0">
                    <Checkbox
                      label={`${track.name} · ${track.instrument}`}
                      checked={selectedTracks.has(track.id)}
                      onChange={(on) => {
                        const next = new Set(selectedTracks);
                        if (on) next.add(track.id);
                        else next.delete(track.id);
                        setSelectedTracks(next);
                      }}
                    />
                    {selectedTracks.has(track.id) && (
                      <div className="grid grid-cols-2 gap-2 pl-6">
                        <input
                          aria-label={`${track.name} destination name`}
                          value={edits[track.id]?.name ?? track.name}
                          onChange={(event) => setEdits({
                            ...edits,
                            [track.id]: { ...edits[track.id], name: event.target.value, instrument: edits[track.id]?.instrument ?? track.instrument },
                          })}
                          className="h-8 min-w-0 rounded-control border border-line-strong bg-ink px-2 text-xs text-content"
                        />
                        <span className="col-span-2 text-[11px] text-muted">
                          Use an instrument ID such as <code>violin</code>, <code>acoustic_piano</code> or <code>program_24</code>.
                        </span>
                        <input
                          aria-label={`${track.name} destination instrument`}
                          value={edits[track.id]?.instrument ?? track.instrument}
                          onChange={(event) => setEdits({
                            ...edits,
                            [track.id]: { ...edits[track.id], instrument: event.target.value, name: edits[track.id]?.name ?? track.name },
                          })}
                          className="h-8 min-w-0 rounded-control border border-line-strong bg-ink px-2 text-xs text-content"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Select
                  label="Place at"
                  value={placement}
                  options={[
                    { value: "end", label: "End of composition" },
                    { value: "cursor", label: "Playback cursor" },
                    { value: "measure", label: "Specified measure" },
                    { value: "original", label: "Original position" },
                  ]}
                  onChange={setPlacement}
                />
                <Select
                  label="Timing"
                  value={alignment}
                  options={[
                    { value: "tempo", label: "Align to destination tempo" },
                    { value: "elapsed", label: "Preserve elapsed timing" },
                  ]}
                  onChange={setAlignment}
                />
                {placement === "measure" && (
                  <label className="text-[13px] text-content">
                    Destination measure
                    <input
                      type="number"
                      min={1}
                      value={measure}
                      onChange={(event) => setMeasure(Math.max(1, Number(event.target.value) || 1))}
                      className="mt-1 h-8 w-full rounded-control border border-line-strong bg-ink px-2 text-xs"
                    />
                  </label>
                )}
                <label className="text-[13px] text-content">
                  Transpose (semitones)
                  <input
                    type="number"
                    min={-127}
                    max={127}
                    value={transpose}
                    onChange={(event) => setTranspose(Number(event.target.value) || 0)}
                    className="mt-1 h-8 w-full rounded-control border border-line-strong bg-ink px-2 text-xs"
                  />
                </label>
              </div>
              {missingSoundfont && (
                <p className="text-xs text-muted">
                  The .mustrack stores SoundFont references, not SoundFont bytes. If a referenced file is unavailable here, playback uses its configured General MIDI fallback.
                </p>
              )}
              <div className="flex justify-end">
                <Button variant="primary" disabled={!selectedTracks.size || busy} onClick={importTracks}>
                  Import selected tracks
                </Button>
              </div>
            </>
          )}
        </section>
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      </div>
      <div className="mt-4 flex justify-end border-t border-line pt-3">
        <Button variant="quiet" onClick={onClose}>Close</Button>
      </div>
    </Modal>
  );
}
