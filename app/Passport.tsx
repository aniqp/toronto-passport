"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Map as MlMap, MapGeoJSONFeature, ExpressionSpecification, MapLayerMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import confetti from "canvas-confetti";
import { supabase, type Stamp } from "@/lib/supabase";

const TOTAL = 158;

const RANKS = [
  { min: 0, name: "Homebody", emoji: "🛋️" },
  { min: 1, name: "Tourist", emoji: "📸" },
  { min: 5, name: "Visitor", emoji: "🎒" },
  { min: 15, name: "Local", emoji: "🍁" },
  { min: 40, name: "Insider", emoji: "🗝️" },
  { min: 80, name: "Legend", emoji: "👑" },
];
const rankFor = (n: number) => [...RANKS].reverse().find((r) => n >= r.min)!;

type Hood = { id: number; name: string };
type Toast = { key: number; text: string };

export default function Passport() {
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [names, setNames] = useState<Record<number, string>>({});
  const [userId, setUserId] = useState<string | null>(null);
  const [stamps, setStamps] = useState<Stamp[]>([]);
  const [online, setOnline] = useState(1);
  const [selected, setSelected] = useState<Hood | null>(null);
  const [tip, setTip] = useState("");
  const [saving, setSaving] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [hover, setHover] = useState<{ id: number; x: number; y: number } | null>(null);
  const namesRef = useRef(names);
  namesRef.current = names;
  const [touring, setTouring] = useState(false);
  const tourRef = useRef(false);
  const labelPts = useRef<Record<number, [number, number]>>({});
  const stampsRef = useRef<Stamp[]>([]);

  // --- derived state -------------------------------------------------------
  const counts = useMemo(() => {
    const c: Record<number, number> = {};
    for (const s of stamps) c[s.neighbourhood_id] = (c[s.neighbourhood_id] ?? 0) + 1;
    return c;
  }, [stamps]);
  stampsRef.current = stamps;
  const mine = useMemo(
    () => new Set(stamps.filter((s) => s.user_id === userId).map((s) => s.neighbourhood_id)),
    [stamps, userId],
  );
  const cityExplored = Object.keys(counts).length;
  const explorers = useMemo(() => new Set(stamps.map((s) => s.user_id)).size, [stamps]);
  const selectedTips = useMemo(
    () =>
      selected
        ? stamps
            .filter((s) => s.neighbourhood_id === selected.id && s.tip)
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
        : [],
    [stamps, selected],
  );

  const pushToast = (text: string) => {
    const key = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { key, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.key !== key)), 4000);
  };

  // --- auth + data + realtime ---------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: s } = await supabase.auth.getSession();
      let uid = s.session?.user.id ?? null;
      if (!uid) {
        const { data, error } = await supabase.auth.signInAnonymously();
        if (error) console.error(error);
        uid = data.user?.id ?? null;
      }
      if (cancelled) return;
      setUserId(uid);

      const { data: rows } = await supabase
        .from("stamps")
        .select("user_id, neighbourhood_id, tip, created_at");
      if (!cancelled && rows) setStamps(rows as Stamp[]);

      const room = supabase.channel("room", { config: { presence: { key: uid ?? "anon" } } });
      room
        .on("presence", { event: "sync" }, () => {
          setOnline(Math.max(1, Object.keys(room.presenceState()).length));
        })
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "stamps" },
          (payload) => {
            const row = payload.new as Stamp;
            setStamps((prev) =>
              prev.some(
                (p) => p.user_id === row.user_id && p.neighbourhood_id === row.neighbourhood_id,
              )
                ? prev
                : [...prev, row],
            );
            flash(row.neighbourhood_id);
            if (row.user_id !== uid) {
              const n = namesRef.current[row.neighbourhood_id] ?? "a neighbourhood";
              pushToast(row.tip ? `📍 ${n}: “${row.tip}”` : `📍 Someone just explored ${n}`);
            }
          },
        )
        .on(
          "postgres_changes",
          { event: "DELETE", schema: "public", table: "stamps" },
          () => {
            supabase
              .from("stamps")
              .select("user_id, neighbourhood_id, tip, created_at")
              .then(({ data }) => data && setStamps(data as Stamp[]));
          },
        )
        .subscribe(async (status) => {
          if (status === "SUBSCRIBED") await room.track({ at: Date.now() });
        });
    })();
    return () => {
      cancelled = true;
      supabase.removeAllChannels();
    };
  }, []);

  // --- map -----------------------------------------------------------------
  useEffect(() => {
    let map: MlMap | undefined;
    (async () => {
      const maplibregl = await import("maplibre-gl");
      // The bundler breaks MapLibre's relative worker URL; serve the worker from /public.
      maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
      if (!mapEl.current) return;
      const m = new maplibregl.Map({
        container: mapEl.current,
        style: "https://tiles.openfreemap.org/styles/dark",
        center: [-79.39, 43.71],
        zoom: 10.2,
        attributionControl: { compact: true },
      });
      map = m;
      mapRef.current = m;
      m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

      m.on("load", async () => {
        const geo = await fetch("/neighbourhoods.geojson").then((r) => r.json());
        const n: Record<number, string> = {};
        for (const f of geo.features) n[f.properties.id] = f.properties.name;
        setNames(n);

        m.addSource("hoods", { type: "geojson", data: geo, promoteId: "id" });
        m.addLayer({
          id: "hoods-fill",
          type: "fill",
          source: "hoods",
          paint: {
            "fill-color": [
              "case",
              ["boolean", ["feature-state", "flash"], false],
              "#ffffff",
              [
                "interpolate",
                ["linear"],
                ["coalesce", ["feature-state", "count"], 0],
                0, "#1b2433",
                1, "#3b2a6b",
                3, "#8a2be2",
                6, "#ff3d81",
                10, "#ff9f1c",
              ],
            ],
            "fill-opacity": [
              "case",
              ["boolean", ["feature-state", "hover"], false],
              0.85,
              0.6,
            ],
            "fill-color-transition": { duration: 600 },
          },
        });
        m.addLayer({
          id: "hoods-line",
          type: "line",
          source: "hoods",
          paint: {
            "line-color": [
              "case",
              ["boolean", ["feature-state", "mine"], false],
              "#ffd166",
              "#5b6b85",
            ],
            "line-width": [
              "case",
              ["boolean", ["feature-state", "mine"], false],
              2.5,
              0.6,
            ],
          },
        });

        // 3D heat: neighbourhoods rise as more Explorers stamp them
        const heatColor = [
          "case",
          ["boolean", ["feature-state", "flash"], false],
          "#ffffff",
          ["==", ["coalesce", ["feature-state", "count"], 0], 0],
          ["case", ["boolean", ["feature-state", "hover"], false], "#34466b", "#161d2a"],
          ["boolean", ["feature-state", "mine"], false],
          [
            "interpolate", ["linear"], ["coalesce", ["feature-state", "count"], 0],
            1, "#ffd166", 6, "#ffb703", 10, "#ff9f1c",
          ],
          [
            "interpolate", ["linear"], ["coalesce", ["feature-state", "count"], 0],
            1, "#6d3bd6", 3, "#8a2be2", 6, "#ff3d81", 10, "#ff9f1c",
          ],
        ] as unknown as ExpressionSpecification;
        m.addLayer({
          id: "hoods-3d",
          type: "fill-extrusion",
          source: "hoods",
          paint: {
            "fill-extrusion-color": heatColor,
            "fill-extrusion-height": [
              "interpolate", ["linear"], ["coalesce", ["feature-state", "count"], 0],
              0, 0, 1, 700, 5, 2200, 20, 6000,
            ],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.88,
            "fill-extrusion-height-transition": { duration: 900 },
            "fill-extrusion-color-transition": { duration: 400 },
          },
        });
        m.moveLayer("hoods-line"); // borders on top of the 3D layer so every section is outlined
        m.setPaintProperty("hoods-line", "line-color", [
          "case", ["boolean", ["feature-state", "mine"], false], "#ffd166", "#4a5d80",
        ]);
        m.easeTo({ pitch: 52, bearing: -20, zoom: 10.4, duration: 2800 });

        // neighbourhood names, revealed as you zoom in
        m.addSource("labels", { type: "geojson", data: "/labels.geojson" });
        fetch("/labels.geojson")
          .then((r) => r.json())
          .then((lg) => {
            for (const f of lg.features) labelPts.current[f.id] = f.geometry.coordinates;
          });
        // any touch of the map ends the tour
        const stopTour = () => {
          if (!tourRef.current) return;
          tourRef.current = false;
          setTouring(false);
          m.stop();
        };
        m.on("mousedown", stopTour);
        m.on("touchstart", stopTour);
        m.on("wheel", stopTour);
        m.addLayer({
          id: "hood-labels",
          type: "symbol",
          source: "labels",
          minzoom: 11,
          layout: {
            "text-field": ["get", "name"],
            "text-font": ["Noto Sans Regular"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10, 14, 14],
            "text-max-width": 7,
            "text-padding": 4,
          },
          paint: {
            "text-color": "#e6ebf5",
            "text-halo-color": "#0b0f17",
            "text-halo-width": 1.6,
          },
        });

        m.moveLayer("hood-labels");

        let hovered: number | null = null;
        const onMove = (e: MapLayerMouseEvent) => {
          const f = e.features?.[0] as MapGeoJSONFeature | undefined;
          if (!f) return;
          if (hovered !== null && hovered !== f.id)
            m.setFeatureState({ source: "hoods", id: hovered }, { hover: false });
          hovered = f.id as number;
          m.setFeatureState({ source: "hoods", id: hovered }, { hover: true });
          m.getCanvas().style.cursor = "pointer";
          setHover({ id: hovered, x: e.point.x, y: e.point.y });
        };
        m.on("mousemove", "hoods-3d", onMove);
        m.on("mousemove", "hoods-fill", onMove);
        m.on("mousemove", (e) => {
          const hit = m.queryRenderedFeatures(e.point, { layers: ["hoods-3d", "hoods-fill"] });
          if (hit.length === 0 && hovered !== null) {
            m.setFeatureState({ source: "hoods", id: hovered }, { hover: false });
            hovered = null;
            m.getCanvas().style.cursor = "";
            setHover(null);
          }
        });
        m.on("mouseout", () => setHover(null));
        m.on("click", ["hoods-3d", "hoods-fill"], (e) => {
          const f = e.features?.[0];
          if (!f) return;
          setSelected({ id: f.id as number, name: f.properties.name });
          setTip("");
        });
        setMapReady(true);
      });
    })();
    return () => map?.remove();
  }, []);

  // push counts + mine into feature-state whenever they change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    for (const idStr of Object.keys(names)) {
      const id = Number(idStr);
      map.setFeatureState(
        { source: "hoods", id },
        { count: counts[id] ?? 0, mine: mine.has(id) },
      );
    }
  }, [counts, mine, mapReady, names]);

  function flash(id: number) {
    const map = mapRef.current;
    if (!map || !map.getSource("hoods")) return;
    map.setFeatureState({ source: "hoods", id }, { flash: true });
    setTimeout(() => map.setFeatureState({ source: "hoods", id }, { flash: false }), 700);
  }

  async function stamp() {
    if (!selected || !userId) return;
    setSaving(true);
    const row = {
      user_id: userId,
      neighbourhood_id: selected.id,
      tip: tip.trim() ? tip.trim().slice(0, 140) : null,
    };
    const { data, error } = await supabase.from("stamps").insert(row).select().single();
    setSaving(false);
    if (error) {
      pushToast(`Couldn't stamp: ${error.message}`);
      return;
    }
    setStamps((prev) =>
      prev.some((p) => p.user_id === userId && p.neighbourhood_id === selected.id)
        ? prev
        : [...prev, data as Stamp],
    );
    flash(selected.id);
    setTip("");
    confetti({
      particleCount: 140,
      spread: 85,
      origin: { y: 0.75 },
      colors: ["#ffd166", "#ff3d81", "#8a2be2", "#ff9f1c", "#ffffff"],
    });
    const before = rankFor(mine.size);
    const after = rankFor(mine.size + 1);
    if (after.name !== before.name) {
      setTimeout(() => {
        confetti({ particleCount: 220, spread: 120, startVelocity: 45, origin: { y: 0.6 } });
        pushToast(`${after.emoji} Rank up! You're now a ${after.name}`);
      }, 500);
    }
  }

  async function startTour() {
    const m = mapRef.current;
    if (!m) return;
    if (tourRef.current) {
      tourRef.current = false;
      setTouring(false);
      m.stop();
      return;
    }
    tourRef.current = true;
    setTouring(true);
    setSelected(null);
    setHover(null);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const fly = (opts: Parameters<MlMap["flyTo"]>[0]) =>
      new Promise<void>((res) => {
        m.once("moveend", () => res());
        m.flyTo({ ...opts, essential: true });
      });
    let bearing = m.getBearing();
    while (tourRef.current) {
      const c: Record<number, number> = {};
      for (const st of stampsRef.current) c[st.neighbourhood_id] = (c[st.neighbourhood_id] ?? 0) + 1;
      let stops = Object.keys(c)
        .map(Number)
        .sort((a, b) => c[b] - c[a])
        .slice(0, 6);
      if (stops.length === 0) stops = [77, 95, 168, 64, 137, 85].filter((id) => labelPts.current[id]);
      for (const id of stops) {
        if (!tourRef.current) return;
        const pt = labelPts.current[id];
        if (!pt) continue;
        bearing += 70;
        await fly({ center: pt, zoom: 12.6, pitch: 62, bearing, duration: 4200, curve: 1.6 });
        if (!tourRef.current) return;
        const tips = stampsRef.current
          .filter((st) => st.neighbourhood_id === id && st.tip)
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        const name = namesRef.current[id] ?? "Toronto";
        const n = c[id] ?? 0;
        pushToast(
          tips[0]
            ? `📍 ${name} · ${n} stamp${n === 1 ? "" : "s"}: “${tips[0].tip}”`
            : `📍 ${name} · ${n} stamp${n === 1 ? "" : "s"}`,
        );
        flash(id);
        await sleep(2600);
      }
      if (!tourRef.current) return;
      bearing += 90;
      await fly({ center: [-79.39, 43.71], zoom: 10.4, pitch: 52, bearing, duration: 5000 });
      await sleep(1500);
    }
  }

  async function share() {
    const r = rankFor(mine.size);
    const text = `${r.emoji} I've explored ${mine.size}/${TOTAL} Toronto neighbourhoods (${r.name}). How much of your city have you seen?`;
    const url = window.location.origin;
    try {
      if (navigator.share) await navigator.share({ title: "Toronto Passport", text, url });
      else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        pushToast("📋 Copied. Paste it anywhere to brag.");
      }
    } catch {
      /* share sheet dismissed */
    }
  }

  async function unstamp() {
    if (!selected || !userId) return;
    await supabase
      .from("stamps")
      .delete()
      .eq("user_id", userId)
      .eq("neighbourhood_id", selected.id);
    setStamps((prev) =>
      prev.filter((p) => !(p.user_id === userId && p.neighbourhood_id === selected.id)),
    );
  }

  const pct = Math.round((mine.size / TOTAL) * 100);
  const hasStamp = selected ? mine.has(selected.id) : false;

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[#0b0f17] text-white">
      <div className="absolute inset-0">
        <div ref={mapEl} style={{ width: "100%", height: "100%" }} />
      </div>

      {/* header */}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="pointer-events-auto rounded-2xl bg-black/60 px-5 py-4 backdrop-blur-md ring-1 ring-white/10">
          <h1 className="text-xl font-bold tracking-tight">
            Toronto <span className="text-[#ffd166]">Passport</span>
          </h1>
          <p className="text-sm text-white/60">How much of your city have you actually seen?</p>
          <div className="mt-3 flex items-end gap-2">
            <span className="text-4xl font-black tabular-nums">{mine.size}</span>
            <span className="pb-1 text-white/60">/ {TOTAL} neighbourhoods · {pct}%</span>
          </div>
          <div className="mt-2 h-1.5 w-56 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#8a2be2] via-[#ff3d81] to-[#ff9f1c] transition-all duration-700"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="rounded-full bg-white/10 px-3 py-1 text-sm font-semibold">
              {rankFor(mine.size).emoji} {rankFor(mine.size).name}
            </span>
            <button
              onClick={share}
              className="rounded-full bg-[#ffd166] px-3 py-1 text-sm font-bold text-black transition hover:brightness-110 active:scale-95"
            >
              Share my passport
            </button>
          </div>
        </div>

        <div className="pointer-events-auto flex flex-col gap-2 rounded-2xl bg-black/60 px-5 py-3 text-sm backdrop-blur-md ring-1 ring-white/10">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-400" />
            </span>
            <span className="tabular-nums font-semibold">{online}</span>
            <span className="text-white/60">exploring right now</span>
          </div>
          <div className="text-white/60">
            <span className="font-semibold text-white tabular-nums">{cityExplored}</span>/{TOTAL} explored by{" "}
            <span className="font-semibold text-white tabular-nums">{explorers}</span> explorers
          </div>
          <button
            onClick={startTour}
            className={`mt-1 w-full rounded-full px-5 py-2.5 text-base font-bold transition active:scale-95 ${
              touring
                ? "bg-white/90 text-black"
                : "bg-gradient-to-r from-[#ffd166] to-[#ff9f1c] text-black shadow-[0_0_30px_rgba(255,209,102,0.5)] hover:brightness-110"
            }`}
          >
            {touring ? "■ Stop tour" : "🎥 Tour the city"}
          </button>
        </div>
      </div>

      {!selected && !touring && (
        <div className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center px-4">
          <div className="rounded-full bg-black/60 px-4 py-2 text-sm text-white/80 backdrop-blur-md ring-1 ring-white/10">
            Tap a neighbourhood you&apos;ve been to and stamp your passport
          </div>
        </div>
      )}
            {touring ? "■ Stop tour" : "🎥 Tour the city"}
          </button>
          {!touring && (
            <div className="rounded-full bg-black/60 px-4 py-2 text-sm text-white/80 backdrop-blur-md ring-1 ring-white/10">
              Or tap a neighbourhood you&apos;ve been to and stamp your passport
            </div>
          )}
        </div>
      )}

      {/* hover tooltip */}
      {hover && names[hover.id] && (
        <div
          className="pointer-events-none absolute z-10 hidden -translate-x-1/2 -translate-y-[130%] whitespace-nowrap rounded-xl bg-black/80 px-3 py-2 text-sm ring-1 ring-white/15 backdrop-blur-md sm:block"
          style={{ left: hover.x, top: hover.y }}
        >
          <div className="font-semibold">
            {mine.has(hover.id) && <span className="text-[#ffd166]">✓ </span>}
            {names[hover.id]}
          </div>
          <div className="text-xs text-white/60">
            {counts[hover.id] ?? 0} {(counts[hover.id] ?? 0) === 1 ? "stamp" : "stamps"} · click to {mine.has(hover.id) ? "see tips" : "stamp"}
          </div>
        </div>
      )}

      {/* toasts */}
      <div className="pointer-events-none absolute left-4 bottom-20 flex max-w-xs flex-col gap-2 sm:bottom-6">
        {toasts.map((t) => (
          <div
            key={t.key}
            className="animate-[fadein_.3s_ease-out] rounded-xl bg-black/75 px-3 py-2 text-sm ring-1 ring-white/10 backdrop-blur-md"
          >
            {t.text}
          </div>
        ))}
      </div>

      {/* side panel */}
      {selected && (
        <div className="absolute inset-x-0 bottom-0 max-h-[60dvh] overflow-y-auto rounded-t-3xl bg-[#111827]/95 p-5 ring-1 ring-white/10 backdrop-blur-md sm:inset-x-auto sm:right-4 sm:top-4 sm:bottom-4 sm:max-h-none sm:w-96 sm:rounded-3xl">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-2xl font-bold leading-tight">{selected.name}</h2>
              <p className="text-sm text-white/60">
                {counts[selected.id] ?? 0}{" "}{(counts[selected.id] ?? 0) === 1 ? "explorer has" : "explorers have"} stamped this
              </p>
            </div>
            <button
              onClick={() => setSelected(null)}
              className="rounded-full px-2 text-2xl leading-none text-white/50 hover:text-white"
              aria-label="Close"
            >
              ×
            </button>
          </div>

          {hasStamp ? (
            <div className="mt-4 flex items-center justify-between rounded-2xl bg-[#ffd166]/10 p-3 ring-1 ring-[#ffd166]/40">
              <span className="font-semibold text-[#ffd166]">✓ Stamped</span>
              <button onClick={unstamp} className="text-xs text-white/50 hover:text-white">
                undo
              </button>
            </div>
          ) : (
            <div className="mt-4 rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/10">
              <label htmlFor="tip" className="flex items-center gap-2 text-sm font-semibold">
                💬 Leave a local tip
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-normal text-white/60">
                  optional
                </span>
              </label>
              <p className="mt-1 text-xs text-white/50">
                Hidden gem, best patio, what to skip. Everyone sees it live on the map.
              </p>
              <textarea
                id="tip"
                value={tip}
                onChange={(e) => setTip(e.target.value.slice(0, 140))}
                placeholder="e.g. Skip the brunch line. The bakery two doors down is better."
                rows={3}
                className="mt-3 w-full resize-none rounded-xl bg-black/30 p-3 text-sm outline-none ring-1 ring-white/15 placeholder:text-white/35 focus:ring-[#ffd166]/60"
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-white/40 tabular-nums">{tip.length}/140</span>
                <button
                  onClick={stamp}
                  disabled={saving || !userId}
                  className="rounded-full bg-[#ffd166]/15 px-4 py-2 text-sm font-semibold text-[#ffd166] ring-1 ring-[#ffd166]/40 transition hover:bg-[#ffd166]/25 active:scale-95 disabled:opacity-50"
                >
                  {saving ? "Stamping…" : tip.trim() ? "Stamp it + post tip" : "I've been here · Stamp it"}
                </button>
              </div>
            </div>
          )}

          <h3 className="mt-6 text-xs font-semibold uppercase tracking-wider text-white/50">
            Local tips
          </h3>
          {selectedTips.length === 0 ? (
            <p className="mt-2 text-sm text-white/40">No tips yet. Be the first local to leave one.</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {selectedTips.map((s) => (
                <li
                  key={s.user_id + s.neighbourhood_id}
                  className="rounded-xl bg-white/5 p-3 text-sm ring-1 ring-white/5"
                >
                  “{s.tip}”
                  {s.user_id === userId && <span className="ml-2 text-xs text-[#ffd166]">you</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
