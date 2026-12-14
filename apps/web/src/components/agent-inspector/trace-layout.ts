import type { Trace, TraceRow } from "./trace-model";

export function offsetOf(row: TraceRow, trace: Trace) {
  if (trace.span && row.at !== undefined) return (row.at - trace.start) / trace.span;
  return row.index / Math.max(1, trace.rows.length - 1);
}

export function traceOutcome(row: TraceRow) {
  if (row.event.chatActivity?.stage === "stopped" && row.event.chatActivity.reason === "provider") return "failed";
  return row.result?.trace?.outcome ?? row.event.trace?.outcome;
}

export function recovered(row: TraceRow) {
  return (row.event.trace?.attempt ?? 1) > 1 && traceOutcome(row) === "ok";
}

export const activityTracks = ["model", "tool", "other"] as const;
type Track = typeof activityTracks[number];
export interface ActivityGroup { first: number; count: number; events: TraceRow[] }

/** Activity is quantized to pixels only here. Details and the waterfall retain the Host times. */
export function activityGroups(trace: Trace, complete: Trace, columns: number) {
  const slots = new Map<Track, TraceRow[][]>(activityTracks.map(track =>
    [track, Array.from({ length: columns }, () => [])]));
  for (const row of trace.rows) {
    const origin = row.event.trace?.resultOf;
    const kind = origin === undefined ? row.event.kind : trace.byId.get(origin)?.event.kind ?? row.event.kind;
    // Loading a skill catalog is activity, but it does not dispatch a Host tool.
    const lane = kind === "model" ? "model" : kind === "tool_call" ? "tool" : "other";
    const start = offsetOf(row, complete) * columns;
    const length = complete.span ? (row.duration ?? 0) * columns / complete.span : 0;
    const first = Math.max(0, Math.min(columns - 1, Math.floor(start)));
    const last = Math.min(columns - 1, Math.max(first, Math.ceil(start + length) - 1));
    const track = slots.get(lane)!;
    for (let i = first; i <= last; i++) track[i]!.push(row);
  }
  return activityTracks.map(track => {
    const groups: ActivityGroup[] = [];
    slots.get(track)!.forEach((events, index) => {
      if (!events.length) return;
      const previous = groups.at(-1);
      if (previous && previous.first + previous.count === index && events.length === previous.events.length
        && events.every((event, i) => event === previous.events[i])) previous.count++;
      else groups.push({ first: index, count: 1, events });
    });
    return { track, groups };
  });
}

export function representative(events: TraceRow[], selected: TraceRow) {
  if (events.includes(selected)) return selected;
  return events.find(row => ["failed", "incomplete"].includes(traceOutcome(row) ?? ""))
    ?? events.find(recovered)
    ?? events.reduce((best, row) => (row.duration ?? 0) > (best.duration ?? 0) ? row : best, events[0]!);
}

export interface TreeEntry { row: TraceRow; guides: boolean[] }

/** Keep siblings together even when another parallel branch emits a receipt between them. */
export function treeEntries(trace: Trace, collapsed: Set<number>, current: TraceRow) {
  const ancestors = new Set<number>();
  for (let parent = current.parent; parent !== undefined && !ancestors.has(parent); parent = trace.byId.get(parent)?.parent)
    ancestors.add(parent);
  const children = new Map<number | undefined, TraceRow[]>();
  for (const row of trace.rows) {
    const siblings = children.get(row.parent);
    if (siblings) siblings.push(row);
    else children.set(row.parent, [row]);
  }
  const stack: TreeEntry[] = (children.get(undefined) ?? []).map(row => ({ row, guides: [] })).reverse();
  const entries: TreeEntry[] = [];
  while (stack.length) {
    const entry = stack.pop()!;
    entries.push(entry);
    const id = entry.row.event.sequence;
    const siblings = children.get(id);
    if (!siblings || (collapsed.has(id) && !ancestors.has(id))) continue;
    for (let i = siblings.length - 1; i >= 0; i--)
      stack.push({ row: siblings[i]!, guides: [...entry.guides.slice(-2), i < siblings.length - 1] });
  }
  return { entries, ancestors };
}
