import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMessage, Packet, ServerEvent, Snapshot } from "@shared/types";

function apply(state: Snapshot | null, event: ServerEvent): Snapshot | null {
  if (event.type === "hello") return event.state;
  if (!state) return state;

  switch (event.type) {
    case "tick":
      return { ...state, tick: event.tick, running: event.running };

    case "agent": {
      const exists = state.agents.some((agent) => agent.id === event.agent.id);
      const agents = exists
        ? state.agents.map((agent) => (agent.id === event.agent.id ? event.agent : agent))
        : [...state.agents, event.agent];
      return { ...state, agents };
    }

    case "psu":
      return { ...state, psu: event.psu };

    case "board":
      return { ...state, board: event.board };

    case "goal":
      return { ...state, goal: event.goal };

    case "busy":
      return { ...state, busy: event.busy };

    case "cache":
      return { ...state, cache: event.cache };

    case "archive":
      return { ...state, archive: event.archive };

    case "chat":
      return { ...state, chats: event.chats, chatActive: event.active };

    case "folders":
      return { ...state, folders: event.folders };

    case "pcs":
      return { ...state, pcs: event.pcs };

    case "offers":
      return { ...state, offers: event.offers };

    case "capability":
      return { ...state, capability: event.request };

    case "permissions":
      return { ...state, permissions: event.permissions };

    case "audit":
      return { ...state, audit: event.audit };

    case "self":
      return { ...state, self: event.self };

    case "assignments":
      return { ...state, assignments: event.assignments };

    case "freepool":
      return { ...state, freePool: event.pool };

    case "subagent": {
      const exists = state.subagents.some((worker) => worker.id === event.subagent.id);
      const subagents = exists
        ? state.subagents.map((worker) => (worker.id === event.subagent.id ? event.subagent : worker))
        : [...state.subagents, event.subagent];
      return { ...state, subagents, freePool: event.pool };
    }

    case "log": {
      const logs = [...state.logs, event.entry];
      if (logs.length > 240) logs.splice(0, logs.length - 240);
      return { ...state, logs };
    }

    case "boot":
      return { ...state, boot: [...state.boot, event.line] };

    default:
      return state;
  }
}

export function useBoard() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [packets, setPackets] = useState<Packet[]>([]);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let disposed = false;
    let retry: number | undefined;
    let socket: WebSocket | undefined;

    const connect = () => {
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
      socketRef.current = socket;

      socket.onopen = () => setConnected(true);

      socket.onclose = () => {
        setConnected(false);
        if (!disposed) retry = window.setTimeout(connect, 1200);
      };

      socket.onerror = () => socket?.close();

      socket.onmessage = (message) => {
        let event: ServerEvent;
        try {
          event = JSON.parse(message.data) as ServerEvent;
        } catch {
          return;
        }

        if (event.type === "packet") {
          setPackets((previous) => {
            const next = [...previous, event.packet];
            return next.length > 90 ? next.slice(next.length - 90) : next;
          });
          return;
        }

        if (event.type === "hello") setPackets([]);
        setSnap((previous) => apply(previous, event));
      };
    };

    connect();

    return () => {
      disposed = true;
      window.clearTimeout(retry);
      socket?.close();
    };
  }, []);

  const send = useCallback((message: ClientMessage) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }, []);

  return { snap, packets, connected, send };
}
