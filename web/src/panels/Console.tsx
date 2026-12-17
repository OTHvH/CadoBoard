import { useEffect, useRef } from "react";
import type { LogEntry } from "@shared/types";

const LEVEL_CLASS: Record<string, string> = {
  info: "",
  warn: "log-warn",
  error: "log-error",
  bus: "log-bus",
};

function formatTime(at: number): string {
  const date = new Date(at);
  return date.toLocaleTimeString([], { hour12: false });
}

export function ConsolePanel({ logs }: { logs: LogEntry[] }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = ref.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [logs.length]);

  return (
    <div className="console" ref={ref}>
      {logs.length === 0 && <div className="empty-small">no bus activity yet</div>}
      {logs.map((entry) => (
        <div key={entry.id} className={`log-line ${LEVEL_CLASS[entry.level] ?? ""}`}>
          <span className="log-time">{formatTime(entry.at)}</span>
          {entry.agent && <span className="log-agent">{entry.agent}</span>}
          <span className="log-text">{entry.text}</span>
        </div>
      ))}
    </div>
  );
}
