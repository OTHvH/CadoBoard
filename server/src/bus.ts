import type { Packet, PacketKind, ServerEvent } from "../../shared/types.ts";
import { uid } from "./util.ts";

interface SendOptions {
  src: string;
  dst: string;
  kind?: PacketKind;
  label: string;
  tokens?: number;
  latencyMs?: number;
}

/**
 * The bus. Every message between chips is a packet, and every packet is
 * visible: it is emitted the moment it is latched, then delivered after a
 * latency proportional to how far it has to travel.
 */
export class Bus {
  private readonly deliveries = new Set<NodeJS.Timeout>();

  constructor(private readonly emit: (event: ServerEvent) => void) {}

  send(options: SendOptions): Packet {
    const packet: Packet = {
      id: uid("pkt"),
      src: options.src,
      dst: options.dst,
      kind: options.kind ?? "REQUEST",
      label: options.label,
      tokens: options.tokens,
      at: Date.now(),
      latencyMs: options.latencyMs ?? 140 + Math.round(Math.random() * 180),
    };

    this.emit({ type: "packet", packet });

    const timer = setTimeout(() => {
      this.deliveries.delete(timer);
    }, packet.latencyMs);
    this.deliveries.add(timer);

    return packet;
  }

  /** Fire a packet and resolve once it has landed on the target. */
  async deliver(options: SendOptions): Promise<Packet> {
    const packet = this.send(options);
    await new Promise<void>((resolve) => setTimeout(resolve, packet.latencyMs));
    return packet;
  }

  dispose(): void {
    for (const timer of this.deliveries) clearTimeout(timer);
    this.deliveries.clear();
  }
}
