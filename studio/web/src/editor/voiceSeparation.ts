import type { ProjectNote } from "../api";

export type SeparationMode =
  | "highest"
  | "lowest"
  | "voices"
  | "automatic"
  | "melody_harmony"
  | "playable_strings";

export type SeparationOptions = {
  mode: SeparationMode;
  voiceCount?: number;
  maxPolyphonyPerTrack?: number;
  pitchThreshold?: number;
  stringCount?: number;
};

export type SeparationResult = {
  groups: ProjectNote[][];
  labels: string[];
  overloadedIds: Set<string>;
  ambiguousIds: Set<string>;
};

type Voice = {
  active: { pitch: number; end: number }[];
  lastPitch: number | null;
  lastStart: number | null;
  lastInterval: number | null;
  firstPitch: number | null;
  notes: ProjectNote[];
};

type State = { voices: Voice[]; cost: number; overloadedIds: Set<string> };

function maxOverlap(notes: ProjectNote[]): number {
  const events = notes.flatMap((note) => [
    { time: note.start, delta: 1 },
    { time: note.end, delta: -1 },
  ]).sort((a, b) => a.time - b.time || a.delta - b.delta);
  let active = 0;
  let maximum = 0;
  for (const event of events) {
    active += event.delta;
    maximum = Math.max(maximum, active);
  }
  return maximum;
}

function highestOrLowest(notes: ProjectNote[], highest: boolean, capacity: number): SeparationResult {
  const chosen = new Set<string>();
  const times = [...new Set(notes.map((note) => note.start))].sort((a, b) => a - b);
  const selected: ProjectNote[] = [];
  for (const time of times) {
    const active = selected.filter((note) => note.end > time);
    if (active.length) continue;
    const candidates = notes.filter((note) => note.start === time && !chosen.has(note.id));
    candidates.sort((a, b) => highest ? b.pitch - a.pitch || a.id.localeCompare(b.id) : a.pitch - b.pitch || a.id.localeCompare(b.id));
    const pick = candidates[0];
    if (pick) {
      chosen.add(pick.id);
      selected.push(pick);
    }
  }
  const remainder = notes.filter((note) => !chosen.has(note.id));
  const overloadedIds = new Set([
    ...polyphonyOverflow(selected, capacity),
    ...polyphonyOverflow(remainder, capacity),
  ]);
  return {
    groups: [selected, remainder].filter((group) => group.length > 0),
    labels: ["Melodic voice", "Remaining notes"].slice(0, remainder.length ? 2 : 1),
    overloadedIds,
    ambiguousIds: new Set(),
  };
}

function emptyVoice(): Voice {
  return { active: [], lastPitch: null, lastStart: null, lastInterval: null, firstPitch: null, notes: [] };
}

function voiceCost(voice: Voice, otherVoices: Voice[], note: ProjectNote): number {
  if (voice.lastPitch === null || voice.lastStart === null) return 0;
  const interval = Math.abs(note.pitch - voice.lastPitch);
  const elapsed = Math.max(0, note.start - voice.lastStart);
  const movement = interval * 0.12;
  const rhythmic = voice.lastInterval === null
    ? elapsed * 0.1
    : Math.abs(elapsed - voice.lastInterval) * 0.2;
  const crossing = otherVoices.reduce((cost, other) => {
    if (other.lastPitch === null) return cost;
    return (voice.lastPitch! - other.lastPitch) * (note.pitch - other.lastPitch) < 0
      ? cost + 10
      : cost;
  }, 0);
  return movement + rhythmic + crossing;
}

function cloneVoice(voice: Voice, at: number): Voice {
  return {
    ...voice,
    active: voice.active.filter((note) => note.end > at),
    notes: [...voice.notes],
  };
}

function stateKey(state: State): string {
  return state.voices.map((voice) =>
    `${voice.lastPitch ?? "_"}:${voice.lastStart ?? "_"}:${voice.active
      .map((note) => `${note.pitch}@${note.end}`)
      .sort()
      .join(",")}:${voice.notes.map((note) => note.id).join(",")}`,
  ).join("|");
}

function assignVoices(
  notes: ProjectNote[],
  requestedVoiceCount: number,
  capacity: number,
): SeparationResult {
  const voiceCount = Math.max(1, Math.min(32, Math.round(requestedVoiceCount)));
  const maxPerVoice = Math.max(1, Math.min(64, Math.round(capacity)));
  const ordered = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch || a.id.localeCompare(b.id));
  let beam: State[] = [{
    voices: Array.from({ length: voiceCount }, emptyVoice),
    cost: 0,
    overloadedIds: new Set(),
  }];
  for (const note of ordered) {
    const expanded: State[] = [];
    for (const state of beam) {
      const voices = state.voices.map((voice) => cloneVoice(voice, note.start));
      const available = voices
        .map((voice, index) => ({ voice, index }))
        .filter(({ voice }) => voice.active.length < maxPerVoice);
      const candidates = available.length
        ? available
        : voices.map((voice, index) => ({ voice, index }));
      for (const { index } of candidates) {
        const nextVoices = voices.map((voice) => ({ ...voice, active: [...voice.active], notes: [...voice.notes] }));
        const target = nextVoices[index];
        const score = voiceCost(target, nextVoices.filter((_, otherIndex) => otherIndex !== index), note);
        const elapsed = target.lastStart === null ? null : note.start - target.lastStart;
        target.active.push({ pitch: note.pitch, end: note.end });
        target.notes.push(note);
        target.firstPitch ??= note.pitch;
        target.lastInterval = elapsed !== null && elapsed > 0 ? elapsed : target.lastInterval;
        target.lastPitch = note.pitch;
        target.lastStart = note.start;
        const overloadedIds = new Set(state.overloadedIds);
        if (!available.length) overloadedIds.add(note.id);
        expanded.push({ voices: nextVoices, cost: state.cost + score, overloadedIds });
      }
    }
    expanded.sort((a, b) => a.cost - b.cost || stateKey(a).localeCompare(stateKey(b)));
    const unique = new Set<string>();
    beam = expanded.filter((state) => {
      const key = stateKey(state);
      if (unique.has(key)) return false;
      unique.add(key);
      return true;
    }).slice(0, 64);
  }
  const best = beam[0] ?? { voices: [], cost: 0, overloadedIds: new Set<string>() };
  const ambiguousIds = new Set<string>();
  const second = beam.find((state) => stateKey(state) !== stateKey(best));
  if (second && second.cost - best.cost < 0.5) {
    const bestAssignment = new Map(best.voices.flatMap((voice, index) => voice.notes.map((note) => [note.id, index] as const)));
    const secondAssignment = new Map(second.voices.flatMap((voice, index) => voice.notes.map((note) => [note.id, index] as const)));
    for (const note of notes) {
      if (bestAssignment.get(note.id) !== secondAssignment.get(note.id)) ambiguousIds.add(note.id);
    }
  }
  const groups = best.voices.map((voice) => voice.notes).filter((group) => group.length > 0);
  return {
    groups,
    labels: groups.map((_, index) => `Voice ${index + 1}`),
    overloadedIds: best.overloadedIds,
    ambiguousIds,
  };
}

export function separateVoices(notes: ProjectNote[], options: SeparationOptions): SeparationResult {
  if (!notes.length) {
    return { groups: [], labels: [], overloadedIds: new Set(), ambiguousIds: new Set() };
  }
  if (options.mode === "highest" || options.mode === "lowest") {
    return highestOrLowest(
      notes,
      options.mode === "highest",
      options.maxPolyphonyPerTrack ?? 1,
    );
  }
  if (options.mode === "melody_harmony") {
    const threshold = options.pitchThreshold ?? 60;
    const melody = notes.filter((note) => note.pitch >= threshold);
    const harmony = notes.filter((note) => note.pitch < threshold);
    const capacity = options.maxPolyphonyPerTrack ?? 10;
    const overloadedIds = new Set([
      ...polyphonyOverflow(melody, capacity),
      ...polyphonyOverflow(harmony, capacity),
    ]);
    return {
      groups: [melody, harmony].filter((group) => group.length > 0),
      labels: ["Melody", "Harmony"].slice(0, harmony.length ? 2 : 1),
      overloadedIds,
      ambiguousIds: new Set(),
    };
  }
  const capacity = options.mode === "playable_strings"
    ? options.maxPolyphonyPerTrack ?? options.stringCount ?? 4
    : options.maxPolyphonyPerTrack ?? 1;
  const voices = options.mode === "voices"
    ? options.voiceCount ?? 2
    : Math.ceil(maxOverlap(notes) / Math.max(1, capacity));
  return assignVoices(notes, voices, capacity);
}

function polyphonyOverflow(notes: ProjectNote[], capacity: number): Set<string> {
  const ids = new Set<string>();
  const times = [...new Set(notes.map((note) => note.start))].sort((a, b) => a - b);
  for (const time of times) {
    const active = notes.filter((note) => note.start <= time && note.end > time);
    if (active.length > capacity) active.forEach((note) => ids.add(note.id));
  }
  return ids;
}
