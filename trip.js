const geoSearch = "https://geosearch.planninglabs.nyc/v2";
const names = new Map([["sq", "square"], ["st", "street"], ["ave", "avenue"], ["av", "avenue"], ["ctr", "center"]]);

function queryKey(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).map((word) => names.get(word) ?? word).join(" ");
}

let localPlaces;

function loadNamedPlaces() {
  localPlaces ??= fetch("./data/nyc-places.json").then(async (response) => {
    if (!response.ok) return [];
    const places = await response.json();
    return places.map(([name, borough, lat, lon]) => ({
      name: queryKey(name),
      words: queryKey(`${name} ${borough}`).split(" "),
      label: `${name}, ${borough}`,
      coord: [lat, lon],
    }));
  }).catch(() => []);
  return localPlaces;
}

async function namedPlaces(text) {
  const key = queryKey(text);
  if (!key || /^\d+\s/.test(key)) return [];
  const query = key.split(" ");
  const matches = [];
  for (const place of await loadNamedPlaces()) {
    if (!query.every((word) => place.words.some((part) => part.startsWith(word)))) continue;
    const score = place.name === key ? 0 : place.name.startsWith(key) ? 1 : 2;
    matches.push({ place, score });
  }
  return matches.sort((a, b) => a.score - b.score || a.place.name.length - b.place.name.length)
    .slice(0, 4).map(({ place }) => place);
}

function mergePlaces(preferred, alternates) {
  const result = [];
  for (const item of [...preferred, ...alternates]) {
    const key = queryKey(item.label.split(",")[0]);
    const label = queryKey(item.label);
    if (result.some((other) => queryKey(other.label) === label
      || (queryKey(other.label.split(",")[0]) === key
        && Math.hypot(other.coord[0] - item.coord[0], other.coord[1] - item.coord[1]) < 0.002))) continue;
    result.push(item);
    if (result.length === 7) break;
  }
  return result;
}

async function searchPlaces(text, exact, bounds, signal) {
  const [south, west, north, east] = bounds;
  const params = new URLSearchParams({
    text, size: "6",
    "boundary.rect.min_lat": south,
    "boundary.rect.min_lon": west,
    "boundary.rect.max_lat": north,
    "boundary.rect.max_lon": east,
    "focus.point.lat": (south + north) / 2,
    "focus.point.lon": (west + east) / 2,
  });
  const response = await fetch(`${geoSearch}/${exact ? "search" : "autocomplete"}?${params}`, { signal });
  if (!response.ok) throw new Error("NYC GeoSearch unavailable");
  const result = await response.json();
  const seen = new Set();
  return result.features.flatMap(({ geometry, properties }) => {
    const [lon, lat] = geometry?.coordinates ?? [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !properties?.label) return [];
    const key = `${lat},${lon}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ label: properties.label.replace(/, NY, USA$/, ""), coord: [lat, lon] }];
  });
}

export function setupTripInputs({ bounds, onSelect, onPick, onReset, status }) {
  const widgets = ["start", "goal"].map((key) => ({
    key,
    input: document.querySelector(`#trip-${key}`),
    list: document.querySelector(`#${key}-results`),
    items: [],
    active: -1,
  }));
  const cache = new Map();
  const marker = document.querySelector("#trip-map-pick");
  const resetButton = document.querySelector("#trip-reset");
  const form = document.querySelector("#trip-form");

  function hide(widget) {
    clearTimeout(widget.timer);
    widget.controller?.abort();
    widget.list.hidden = true;
    widget.input.setAttribute("aria-expanded", "false");
    widget.input.removeAttribute("aria-activedescendant");
    widget.active = -1;
  }

  async function accept(widget, result) {
    if (!result) return;
    const selection = ++widget.selection;
    hide(widget);
    const error = await onSelect(widget.key, result, () => selection === widget.selection);
    if (selection !== widget.selection || error === false) return;
    if (error) {
      status(error, true);
      return;
    }
    widget.input.value = result.label;
    widget.input.focus({ preventScroll: true });
  }

  function show(widget, places) {
    widget.items = places;
    widget.active = -1;
    widget.input.removeAttribute("aria-activedescendant");
    widget.list.replaceChildren(...places.map((place, index) => {
      const option = document.createElement("li");
      option.id = `${widget.key}-place-${index}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      option.textContent = place.label;
      option.addEventListener("pointerdown", (event) => event.preventDefault());
      option.addEventListener("click", () => accept(widget, place));
      return option;
    }));
    widget.list.hidden = !places.length;
    widget.input.setAttribute("aria-expanded", String(!!places.length));
  }

  async function search(widget, exact = false) {
    clearTimeout(widget.timer);
    widget.controller?.abort();
    const text = widget.input.value.trim();
    if (text.length < 3) return hide(widget);
    const controller = new AbortController();
    widget.controller = controller;
    const key = `${Number(exact)}:${queryKey(text)}`;
    try {
      const local = mergePlaces(await namedPlaces(text), []);
      if (!exact && local.length && !controller.signal.aborted) show(widget, local);
      let places = cache.get(key);
      if (!places) {
        try {
          const addresses = await searchPlaces(text, exact, bounds,
            AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]));
          places = exact ? mergePlaces(addresses, local) : mergePlaces(local, addresses);
        } catch (error) {
          if (!local.length) throw error;
          places = local;
        }
      }
      if (controller.signal.aborted || widget.input.value.trim() !== text) return;
      if (cache.size >= 80) cache.delete(cache.keys().next().value);
      cache.set(key, places);
      if (exact && places.length === 1) {
        accept(widget, places[0]);
      } else {
        show(widget, places);
        if (places.length) status("Choose a matching address.");
        else if (exact) status("No matching NYC address or place. Try a full address or pick on the map.", true);
        else status("No nearby suggestions. Press Enter to search the full address.");
      }
    } catch {
      if (!controller.signal.aborted) {
        hide(widget);
        status("NYC address search is temporarily unavailable. You can pick on the map.", true);
      }
    }
  }

  function highlight(widget, change) {
    widget.active = widget.active === -1 && change < 0
      ? widget.items.length - 1
      : (widget.active + change + widget.items.length) % widget.items.length;
    for (const [index, row] of [...widget.list.children].entries()) {
      row.setAttribute("aria-selected", String(index === widget.active));
    }
    const option = widget.list.children[widget.active];
    widget.input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }

  widgets.forEach((widget) => {
    widget.input.disabled = false;
    widget.selection = 0;
    widget.input.addEventListener("input", () => {
      widget.selection += 1;
      hide(widget);
      if (widget.input.value.trim().length >= 3) {
        widget.timer = setTimeout(() => search(widget), 320);
      }
    });
    widget.input.addEventListener("keydown", (event) => {
      const hasChoices = !widget.list.hidden && widget.items.length;
      if (event.key === "Escape") hide(widget);
      if (hasChoices && ["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        highlight(widget, event.key === "ArrowDown" ? 1 : -1);
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (hasChoices && widget.active >= 0) accept(widget, widget.items[widget.active]);
        else search(widget, true);
      }
    });
    widget.input.addEventListener("blur", () => hide(widget));
  });
  marker.disabled = false;
  resetButton.disabled = false;
  marker.addEventListener("click", onPick);
  resetButton.addEventListener("click", onReset);
  form.addEventListener("submit", (event) => event.preventDefault());

  return {
    setPlaces(places) {
      widgets.forEach((widget) => {
        hide(widget);
        widget.input.value = places[widget.key].label;
      });
    },
    setPicking(picking) {
      marker.setAttribute("aria-pressed", String(picking));
      marker.lastChild.textContent = picking ? " Cancel pick" : " Pick on map";
    },
  };
}
