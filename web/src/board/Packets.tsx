import { useEffect, useRef } from "react";
import type { Packet, PacketKind } from "@shared/types";
import { BOARD, route, type Point, type Rect } from "./layout";

const COLORS: Record<PacketKind, string> = {
  REQUEST: "#ffb347",
  RESPONSE: "#5ef2c0",
  BROADCAST: "#7aa2ff",
  INTERRUPT: "#ff5f56",
  DMA: "#8fd3ff",
  POWER: "#d7b45a",
};

interface Track {
  points: Point[];
  cumulative: number[];
  total: number;
}

function buildTrack(points: Point[]): Track {
  const cumulative: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    cumulative.push(total);
  }
  return { points, cumulative, total };
}

function pointAt(track: Track, t: number): Point {
  if (track.points.length === 0) return { x: 0, y: 0 };
  if (track.points.length === 1) return track.points[0];

  const target = Math.max(0, Math.min(1, t)) * track.total;
  for (let i = 1; i < track.cumulative.length; i += 1) {
    if (track.cumulative[i] >= target) {
      const segment = track.cumulative[i] - track.cumulative[i - 1] || 1;
      const local = (target - track.cumulative[i - 1]) / segment;
      const a = track.points[i - 1];
      const b = track.points[i];
      return { x: a.x + (b.x - a.x) * local, y: a.y + (b.y - a.y) * local };
    }
  }
  return track.points[track.points.length - 1];
}

function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export function PacketLayer({
  packets,
  geometry,
}: {
  packets: Packet[];
  geometry: Record<string, Rect>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const packetsRef = useRef(packets);
  const geometryRef = useRef(geometry);

  packetsRef.current = packets;
  geometryRef.current = geometry;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let frame = 0;
    let width = 1;
    let height = 1;
    let dpr = 1;

    const tracks = new Map<string, Track>();
    let lastGeometry = geometryRef.current;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = parent.clientWidth;
      height = parent.clientHeight;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    resize();
    const observer = new ResizeObserver(resize);
    if (canvas.parentElement) observer.observe(canvas.parentElement);

    const trackFor = (src: string, dst: string): Track => {
      const key = `${src}>${dst}`;
      const cached = tracks.get(key);
      if (cached) return cached;

      const a = geometryRef.current[src] ?? geometryRef.current.chipset;
      const b = geometryRef.current[dst] ?? geometryRef.current.chipset;
      const points = a && b ? route(a, b, key.length * 7 + src.length) : [];
      const track = buildTrack(points);
      tracks.set(key, track);
      return track;
    };

    const draw = () => {
      frame = requestAnimationFrame(draw);

      if (geometryRef.current !== lastGeometry) {
        tracks.clear();
        lastGeometry = geometryRef.current;
      }

      const scale = (width / BOARD.w) * dpr;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.globalCompositeOperation = "lighter";

      const now = Date.now();

      for (const packet of packetsRef.current) {
        const age = now - packet.at;
        if (age < -50) continue;

        const duration = 820 + packet.latencyMs;
        const t = age / duration;
        if (t > 1.3) continue;

        const track = trackFor(packet.src, packet.dst);
        if (track.total === 0) continue;

        const head = Math.max(0, Math.min(1, t));
        const fade = t > 1 ? Math.max(0, 1 - (t - 1) / 0.3) : 1;
        const color = COLORS[packet.kind] ?? "#ffffff";

        for (let k = 7; k >= 1; k -= 1) {
          const point = pointAt(track, Math.max(0, head - k * 0.022));
          context.beginPath();
          context.arc(point.x, point.y, Math.max(0.8, 3.4 - k * 0.35), 0, Math.PI * 2);
          context.fillStyle = withAlpha(color, (1 - k / 8) * 0.34 * fade);
          context.fill();
        }

        const position = pointAt(track, head);
        context.shadowBlur = 18;
        context.shadowColor = color;
        context.beginPath();
        context.arc(position.x, position.y, 4.2, 0, Math.PI * 2);
        context.fillStyle = withAlpha(color, fade);
        context.fill();
        context.shadowBlur = 0;

        context.beginPath();
        context.arc(position.x, position.y, 1.5, 0, Math.PI * 2);
        context.fillStyle = withAlpha("#ffffff", 0.9 * fade);
        context.fill();
      }

      context.globalCompositeOperation = "source-over";
    };

    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="packet-canvas" />;
}
