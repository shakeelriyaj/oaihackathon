"""Build the NYC walking graph and named-place search index from local public extracts."""
import argparse
from array import array
from collections import Counter
import gzip
import json
import math
from pathlib import Path
import struct
import sys

import osmium
from shapely import Point, contains_xy, prepare, union_all
from shapely.geometry import shape

WALKABLE = {
    "primary", "secondary", "tertiary", "residential", "unclassified", "living_street",
    "pedestrian", "footway", "path", "steps", "service", "track", "crossing", "corridor",
}
DENIED = {"no", "private", "customers", "permit"}
EXPLICIT_FOOT = {"yes", "designated", "permissive"}


def place_name(tags):
    name = tags.get("name", "").strip()
    if not name or len(name) > 115 or tags.get("access") in DENIED:
        return None
    if (
        tags.get("tourism") in {"attraction", "museum", "gallery", "zoo", "viewpoint"}
        or tags.get("railway") in {"station", "halt"}
        or tags.get("public_transport") == "station"
        or tags.get("shop") in {"mall", "supermarket"}
        or tags.get("leisure") in {"park", "stadium", "garden", "nature_reserve"}
        or tags.get("amenity") in {"university", "college", "hospital", "library", "theatre", "marketplace", "ferry_terminal"}
        or tags.get("place") in {"square", "neighbourhood", "suburb", "quarter"}
    ):
        return name
    return None


class NYCSnapshot(osmium.SimpleHandler):
    def __init__(self, boroughs):
        super().__init__()
        self.boroughs = boroughs
        self.city = union_all([geometry for _, geometry in boroughs])
        prepare(self.city)
        self.bounds = self.city.bounds
        self.places = {}
        self.nodes = {}
        self.latitude = array("i")
        self.longitude = array("i")
        self.parent = array("I")
        self.edges = set()
        self.edge_from = array("I")
        self.edge_to = array("I")

    def inside(self, lon, lat):
        west, south, east, north = self.bounds
        return west <= lon <= east and south <= lat <= north and contains_xy(self.city, lon, lat)

    def add_place(self, name, lon, lat):
        if not self.inside(lon, lat):
            return
        point = Point(lon, lat)
        borough = next((name for name, geometry in self.boroughs if geometry.covers(point)), None)
        if not borough:
            return
        key = (name.casefold(), borough, round(lat, 3), round(lon, 3))
        self.places.setdefault(key, [name, borough, round(lat, 6), round(lon, 6)])

    def node(self, node):
        name = place_name(node.tags)
        if name and node.location.valid():
            self.add_place(name, node.location.lon, node.location.lat)

    def node_index(self, lat, lon, ref=None):
        if ref is not None and ref in self.nodes:
            return self.nodes[ref]
        index = len(self.parent)
        self.latitude.append(round(lat * 1e6))
        self.longitude.append(round(lon * 1e6))
        self.parent.append(index)
        if ref is not None:
            self.nodes[ref] = index
        return index

    def root(self, index):
        while self.parent[index] != index:
            self.parent[index] = self.parent[self.parent[index]]
            index = self.parent[index]
        return index

    def add_edge(self, a, b):
        if a == b:
            return
        key = (min(a, b) << 32) + max(a, b)
        if key in self.edges:
            return
        self.edges.add(key)
        self.edge_from.append(a)
        self.edge_to.append(b)
        self.parent[self.root(a)] = self.root(b)

    def way(self, way):
        tags = way.tags
        foot = tags.get("foot", "")
        highway = tags.get("highway")
        walkable = (
            (highway in WALKABLE or (foot in EXPLICIT_FOOT and highway in {"cycleway", "trunk"}))
            and foot not in DENIED | {"use_sidepath"}
            and (tags.get("access") not in DENIED or foot in EXPLICIT_FOOT)
            and tags.get("motorroad") != "yes"
            and tags.get("indoor") != "yes"
        )
        name = place_name(tags)
        if not walkable and not name:
            return
        coords = [(n.ref, n.location.lon, n.location.lat) for n in way.nodes if n.location.valid()]
        if not coords:
            return
        if name:
            if coords[0][0] == coords[-1][0] and len(coords) > 2:
                coords_for_name = coords[:-1]
            else:
                coords_for_name = coords
            lon = sum(p[1] for p in coords_for_name) / len(coords_for_name)
            lat = sum(p[2] for p in coords_for_name) / len(coords_for_name)
            self.add_place(name, lon, lat)
        if not walkable:
            return

        inside = [self.inside(lon, lat) for _, lon, lat in coords]
        for i, ((a, lon1, lat1), (b, lon2, lat2)) in enumerate(zip(coords, coords[1:])):
            if not inside[i] or not inside[i + 1] or a == b or (lon1, lat1) == (lon2, lat2):
                continue
            # Suppress duplicate source segments before inserting intermediate vertices.
            first = self.node_index(lat1, lon1, a)
            last = self.node_index(lat2, lon2, b)
            shared = (min(first, last) << 32) + max(first, last)
            if shared in self.edges:
                continue
            length = math.hypot(111195 * (lat2 - lat1), 84300 * (lon2 - lon1))
            parts = max(1, math.ceil(length / 40))
            if parts > 1:
                self.edges.add(shared)
            previous = first
            for j in range(1, parts):
                portion = j / parts
                next_index = self.node_index(lat1 + (lat2 - lat1) * portion, lon1 + (lon2 - lon1) * portion)
                self.add_edge(previous, next_index)
                previous = next_index
            self.add_edge(previous, last)

    def write(self, output):
        components = array("I", (self.root(vertex) for vertex in range(len(self.parent))))
        sizes = Counter(components)
        remap = array("i", [-1]) * len(components)
        kept_lat = array("i")
        kept_lon = array("i")
        kept_components = array("I")
        for i, root in enumerate(components):
            if sizes[root] < 24:
                continue
            remap[i] = len(kept_lat)
            kept_lat.append(self.latitude[i])
            kept_lon.append(self.longitude[i])
            kept_components.append(root)
        starts, ends = array("I"), array("I")
        for a, b in zip(self.edge_from, self.edge_to):
            if remap[a] >= 0 and remap[b] >= 0:
                starts.append(remap[a])
                ends.append(remap[b])
        assert all(len(x) > 1000 for x in (kept_lat, starts))
        output.mkdir(parents=True, exist_ok=True)
        with (output / "nyc-network.bin.gz").open("wb") as file:
            with gzip.GzipFile(filename="", mode="wb", fileobj=file, mtime=0, compresslevel=6) as packed:
                packed.write(struct.pack("<4I", 0x43524E59, 1, len(kept_lat), len(starts)))
                for values in (kept_lat, kept_lon, kept_components, starts, ends):
                    if sys.byteorder != "little":
                        values.byteswap()
                    packed.write(values.tobytes())
        places = sorted(self.places.values(), key=lambda x: (x[0].casefold(), x[1], x[2], x[3]))
        (output / "nyc-places.json").write_text(json.dumps(places, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(f"{len(kept_lat):,} nodes, {len(starts):,} segments, {len(places):,} places. Largest components: {sizes.most_common(5)}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("pbf", type=Path)
    parser.add_argument("boroughs", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    bounds = json.loads(args.boroughs.read_text())
    boroughs = [(item["properties"]["boroname"], shape(item["geometry"]).simplify(0.000003, preserve_topology=True)) for item in bounds["features"]]
    for _, geometry in boroughs:
        prepare(geometry)
    snapshot = NYCSnapshot(boroughs)
    snapshot.apply_file(str(args.pbf), locations=True, idx="flex_mem")
    snapshot.write(args.output)


if __name__ == "__main__":
    main()
