/** Budget the complete delivery, preserving coordination and expandable evidence. */
import type { EngineContextEvidence } from "../../engine/protocol/engine-protocol";
import type { CompactProjectContext } from "./project";
import type { MeshContextPacket } from "./packet";

export function selectCompactContext(base: CompactProjectContext, packet: MeshContextPacket) {
  const { content, included } = packet;
  // An answer without a packet says only how the compiler stands: an agent pays for every further field.
  const fallback = { ...base, contextPacket: { state: packet.state } };
  if (!content || !included?.length) return fallback;
  const ids = new Set(included);
  const events = [...base.events, ...base.decisions];
  if (events.some(event => !ids.has(`event.${event.eventId}`))
    || base.knowledge?.some(record => !ids.has(`knowledge.${record.recordId}`))) return fallback;
  const eventRef = (event: CompactProjectContext["events"][number]) => ({
    eventId: event.eventId, eventType: event.eventType,
    sourceSessionId: event.sourceSessionId, contextRef: `event.${event.eventId}`,
  });
  const compiled = { ...base, schema: "granttap.project-context.compiled.v1" as const,
    events: base.events.map(eventRef), decisions: base.decisions.map(eventRef),
    knowledge: base.knowledge?.map(({ content: _content, ...record }) => ({
      ...record, contextRef: `knowledge.${record.recordId}`,
    })), contextPacket: { state: packet.state, content, omitted: packet.omitted } };
  // Compare the entire JSON response: citations and transport metadata cost tokens too.
  // A byte guard complements the same deterministic character estimate used in research.
  const size = (value: unknown) => {
    const json = JSON.stringify(value);
    return { characters: json.length, bytes: Buffer.byteLength(json) };
  };
  const before = size(fallback), after = size(compiled);
  return after.characters < before.characters && after.bytes < before.bytes ? compiled : fallback;
}

/** Characters one piece of evidence costs in a packet beside its text: its tag, source and citation. */
const WRAPPER_CHARS = 130;

const words = (event: CompactProjectContext["events"][number]) =>
  [event.question, event.answer, event.reason, event.summary].filter(Boolean).join("\n");

/** The texts the compact answer shows, as plain lines: inside JSON no repeated line could be recognised. */
export function compactEvidence(base: CompactProjectContext): EngineContextEvidence[] {
  const item = (id: string, source: string, content: string, priority: "high" | "normal"): EngineContextEvidence =>
    ({ id, source, content, priority, state: "unverified", derivation: "memory" });
  return [
    ...[...base.events, ...base.decisions].map((event) => item(`event.${event.eventId}`, "mesh.event", words(event), "normal")),
    ...(base.knowledge ?? []).map((record) => item(`knowledge.${record.recordId}`, "weavatrix.memory", record.content, "high")),
  ].filter((value) => value.content.trim());
}

/** True when the repeated lines outweigh the packet's own wrapping; otherwise compiling could only waste work. */
export function worthCompiling(evidence: EngineContextEvidence[]): boolean {
  const seen = new Set<string>();
  let repeated = 0;
  for (const { content } of evidence) for (const line of content.split("\n")) {
    const text = line.trim();
    if (seen.has(text)) repeated += text.length;
    else seen.add(text);
  }
  return repeated > evidence.length * WRAPPER_CHARS;
}
