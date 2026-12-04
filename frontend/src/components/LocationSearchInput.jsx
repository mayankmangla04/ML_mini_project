import React, { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Search, X } from "lucide-react";
import { searchLocations } from "../services/api";

export default function LocationSearchInput({
  label,
  placeholder,
  value,
  selectedLocation,
  onQueryChange,
  onSelectLocation,
}) {
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleSearch = async (queryText) => {
    const q = (queryText ?? value).trim();
    if (q.length < 2) {
      setError("Enter at least 2 characters to search.");
      setResults([]);
      setOpen(true);
      return;
    }

    setLoading(true);
    setError(null);
    setOpen(true);
    try {
      const data = await searchLocations(q, 5);
      setResults(data.results || []);
    } catch (err) {
      setError(err.message || "Location search failed.");
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <label className="block text-xs font-medium uppercase tracking-wider text-slate-300">
        {label}
      </label>
      <div className="mt-1.5 flex gap-2">
        <div className="relative flex-1">
          <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={value}
            onChange={(e) => {
              onQueryChange(e.target.value);
              if (selectedLocation) onSelectLocation(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSearch(e.currentTarget.value);
              }
            }}
            placeholder={placeholder}
            className="w-full rounded-lg border border-slate-700 bg-navy-950 py-2 pl-9 pr-8 text-sm text-slate-100 placeholder-slate-500 focus:border-teal-500 focus:outline-none"
          />
          {value && (
            <button
              type="button"
              onClick={() => {
                onQueryChange("");
                onSelectLocation(null);
                setResults([]);
                setOpen(false);
                setError(null);
              }}
              aria-label={`Clear ${label}`}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => handleSearch()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-teal-500/40 bg-teal-500/15 px-3 py-2 text-xs font-medium text-teal-200 transition hover:bg-teal-500/25 disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          Search
        </button>
      </div>

      {selectedLocation && (
        <p className="mt-1 font-mono text-[11px] text-teal-300">
          Selected: {selectedLocation.lat.toFixed(4)}, {selectedLocation.lon.toFixed(4)}
        </p>
      )}

      {open && (
        <div className="absolute z-30 mt-1.5 w-full rounded-lg border border-slate-700 bg-navy-850 shadow-xl">
          {loading && (
            <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-slate-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-teal-400" />
              Searching Nominatim...
            </div>
          )}
          {!loading && error && (
            <div className="px-3 py-2.5 text-xs text-rose-300">{error}</div>
          )}
          {!loading && !error && results.length === 0 && (
            <div className="px-3 py-2.5 text-xs text-slate-400">
              No matching locations found. Try a more specific city or address.
            </div>
          )}
          {!loading &&
            !error &&
            results.map((item, idx) => (
              <button
                key={`${item.lat}-${item.lon}-${idx}`}
                type="button"
                onClick={() => {
                  onSelectLocation(item);
                  onQueryChange(item.display_name || item.name);
                  setOpen(false);
                }}
                className="flex w-full items-start gap-2.5 border-b border-slate-800 px-3 py-2.5 text-left last:border-b-0 hover:bg-navy-800"
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-teal-400" />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-slate-100">{item.name}</div>
                  <div className="truncate text-[11px] text-slate-400">{item.display_name}</div>
                </div>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
